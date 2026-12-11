import {lstat, mkdir, readdir, rm} from 'node:fs/promises';
import * as path from 'node:path';
import {uniq} from 'es-toolkit';
import ms from 'ms';
import {groupResources} from '../../lib/docker.js';
import {resolveHostPath} from '../../lib/host-fs.js';
import {toIntervalMs} from '../../lib/settings-fields.js';
import {stageCoolifyBackups} from './coolify-staging.js';
import {describeError} from './file-walk.js';
import {evaluateHold} from './hold.js';
import {
  CACHEDIR_TAG,
  claimOwnedFolder,
  COOLIFY_BACKUPS_PATH,
  COOLIFY_DATA_PATH,
  ensureCacheDirTag,
  findReadyPathProblems,
  getReadyLayout,
  isInsidePath,
  toLocalPath,
} from './layout.js';
import {listOpenFilesChecked} from './open-files.js';
import {getResourceSettings, isDatabaseExcluded} from './settings-schema.js';
import {
  discoverDatabases,
  toForeignResourcePaths,
  toMountSources,
} from './sqlite-discovery.js';
import {
  deleteExpiredSnapshots,
  DUE_TOLERANCE_S,
  getNewestSnapshotEpoch,
  isSnapshotDue,
  takeSnapshot,
} from './sqlite-snapshot.js';

export const RUN_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_STORED_ERRORS = 50;
const NOT_RUNNING_MESSAGE = 'The resource is not running.';

export function groupBackupResources(
  containers,
  {isVolumeScanEnabled = false} = {},
) {
  return new Map(
    groupResources(containers).map(resource => [
      resource.key,
      {
        ...resource,
        sources: resource.containers.flatMap(container =>
          toMountSources(container.mounts ?? [], {isVolumeScanEnabled}).map(
            source => ({path: source, service: container.service}),
          ),
        ),
      },
    ]),
  );
}

function attributeServices(databases, sources) {
  return databases.map(database => ({
    ...database,
    services: uniq(
      sources
        .filter(source => isInsidePath(database.path, source.path))
        .map(source => source.service),
    ),
  }));
}

function startRunTimer(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new Error(
          `The run took longer than ${ms(timeoutMs, {long: true})} and was stopped`,
        ),
      ),
    timeoutMs,
  );
  timer.unref?.();
  return {signal: controller.signal, stop: () => clearTimeout(timer)};
}

async function prepareWorkDir(fsRoot, layout) {
  const work = toLocalPath(fsRoot, layout.work);
  const ready = toLocalPath(fsRoot, layout.ready);
  await mkdir(ready, {recursive: true});
  await mkdir(work, {recursive: true, mode: 0o700});
  const entries = await readdir(work);
  if (entries.length > 0 && !entries.includes(CACHEDIR_TAG)) {
    throw new Error(
      `${layout.work} holds files this panel did not write, so it was left alone`,
    );
  }
  const [readyStats, workStats] = await Promise.all([
    lstat(ready),
    lstat(work),
  ]);
  if (!workStats.isDirectory() || readyStats.dev !== workStats.dev) {
    throw new Error(
      `${layout.work} must be a folder on the same filesystem as ${layout.ready}`,
    );
  }
  await ensureCacheDirTag(work);
  for (const entry of entries) {
    if (entry !== CACHEDIR_TAG) {
      await rm(path.join(work, entry), {recursive: true, force: true});
    }
  }
}

function toScanRecord(discovery, scannedAt) {
  return {
    databases: discovery.databases.map(({path: databasePath, services}) => ({
      path: databasePath,
      services,
    })),
    scannedAt,
    scanError: discovery.errors.slice(0, MAX_STORED_ERRORS).join('\n'),
  };
}

function toIntervalSeconds(config) {
  const intervalMs = toIntervalMs(config.interval);
  if (intervalMs === null) {
    throw new Error(`Invalid interval "${config.interval}"`);
  }
  return Math.floor(intervalMs / 1000);
}

export function createBackupsRunner(deps) {
  const {fsRoot, now, readSettings, readState, patchState} = deps;
  const writeResourceSettings = deps.writeResourceSettings ?? (async () => {});
  const runTimeoutMs = deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
  const resolvePath =
    deps.resolveHostPath ?? (hostPath => resolveHostPath(hostPath, {fsRoot}));

  async function resolveLayout(config) {
    const configured = findReadyPathProblems(config);
    if (configured.length > 0) {
      throw new Error(configured.join('; '));
    }
    const {isCoolifyStagingEnabled} = config;
    const [ready, coolifyBackupsPath, coolifyDataPath] = await Promise.all([
      resolvePath(config.readyPath),
      isCoolifyStagingEnabled ? resolvePath(COOLIFY_BACKUPS_PATH) : null,
      resolvePath(COOLIFY_DATA_PATH),
    ]);
    const resolved = findReadyPathProblems({
      readyPath: ready,
      coolifyBackupsPath,
      coolifyDataPath,
      isCoolifyStagingEnabled,
    });
    if (resolved.length > 0) {
      throw new Error(
        `${resolved.join('; ')} once symlinks are followed (${ready})`,
      );
    }
    const layout = getReadyLayout(ready);
    const work = await resolvePath(layout.work);
    if (isInsidePath(work, ready) || isInsidePath(ready, work)) {
      throw new Error(`${layout.work} leads into the ready folder ${ready}`);
    }
    return {layout: {...layout, work}, coolifyBackupsPath};
  }

  async function discoverResource(
    group,
    {layout, mountTable, projects, signal},
  ) {
    const resolved = await Promise.allSettled(
      group.sources.map(source => resolvePath(source.path)),
    );
    const errors = [];
    const sources = [];
    resolved.forEach((outcome, index) => {
      const {path: sourcePath, service} = group.sources[index];
      if (outcome.status === 'fulfilled') {
        sources.push({path: outcome.value, service});
      } else {
        errors.push(
          `Mount ${sourcePath} skipped: ${describeError(outcome.reason)}`,
        );
      }
    });
    const discovery = await discoverDatabases({
      fsRoot,
      sources: sources.map(source => source.path),
      excludedPaths: [
        layout.ready,
        layout.work,
        ...toForeignResourcePaths(group.project, projects),
      ],
      mountTable,
      signal,
    });
    return {
      databases: attributeServices(discovery.databases, sources),
      errors: [...errors, ...discovery.errors],
    };
  }

  async function isDatabaseDue(context, databasePath, intervalS) {
    if (context.isForced) {
      return true;
    }
    const newestEpoch = await getNewestSnapshotEpoch({
      fsRoot,
      readyPath: context.layout.ready,
      databasePath,
    });
    return isSnapshotDue({newestEpoch, nowS: context.nowS, intervalS});
  }

  async function protectDatabase(context, databasePath, options) {
    const {config, intervalS, canSnapshot} = options;
    const {layout, nowS, isHeld, isWorkReady, signal} = context;
    signal.throwIfAborted();
    const snapshotArgs = {fsRoot, readyPath: layout.ready, databasePath};
    const result = {snapshot: null, errors: []};
    const isDue =
      canSnapshot && (await isDatabaseDue(context, databasePath, intervalS));
    if (isDue && !isWorkReady) {
      result.errors.push(`Snapshot of ${databasePath} skipped: no work folder`);
    } else if (isDue) {
      try {
        result.snapshot = await takeSnapshot({
          ...snapshotArgs,
          workPath: layout.work,
          nowS,
          signal,
          copyDatabase: deps.copyDatabase,
        });
      } catch (error) {
        result.errors.push(
          `Snapshot of ${databasePath} failed: ${describeError(error)}`,
        );
      }
    }
    if (!isHeld) {
      try {
        const retention = await deleteExpiredSnapshots({
          ...snapshotArgs,
          keepCount: config.keepCount,
          keepDays: config.keepDays,
        });
        result.errors.push(
          ...retention.errors.map(
            error => `Retention for ${databasePath}: ${error}`,
          ),
        );
      } catch (error) {
        result.errors.push(
          `Retention for ${databasePath} failed: ${describeError(error)}`,
        );
      }
    }
    return result;
  }

  function recordLastSnapshot(key, nowMs, {errors, snapshotCount}) {
    const hasErrors = errors.length > 0;
    return patchState({
      resources: {
        [key]: {
          lastSnapshot: {
            at: nowMs,
            status: hasErrors ? 'error' : 'success',
            message: hasErrors
              ? errors.join('\n')
              : `${snapshotCount} snapshot${snapshotCount === 1 ? '' : 's'} taken`,
          },
        },
      },
    });
  }

  async function failResources(context, resources, error, prefix) {
    context.runErrors.push(`${prefix}: ${describeError(error)}`);
    for (const [key] of resources) {
      await recordLastSnapshot(key, context.nowMs, {
        errors: [describeError(error)],
        snapshotCount: 0,
      });
    }
  }

  async function needsDiscovery(context, {savedPaths, scannedAt, intervalS}) {
    if (context.isForced || scannedAt === null) {
      return true;
    }
    const scanAgeS = context.nowS - Math.floor(scannedAt / 1000);
    if (scanAgeS + DUE_TOLERANCE_S >= intervalS) {
      return true;
    }
    const dues = await Promise.all(
      savedPaths.map(databasePath =>
        isDatabaseDue(context, databasePath, intervalS),
      ),
    );
    return dues.includes(true);
  }

  async function applySavedRetention(context, savedPaths, options, outcome) {
    for (const databasePath of savedPaths) {
      if (context.retainedPaths.has(databasePath)) {
        continue;
      }
      context.retainedPaths.add(databasePath);
      const result = await protectDatabase(context, databasePath, {
        ...options,
        canSnapshot: false,
      });
      outcome.hasAttempted ||= result.errors.length > 0;
      outcome.errors.push(...result.errors);
    }
  }

  async function settleOnlyServices(key, config, discovery) {
    if (
      !config?.onlyServices ||
      discovery.errors.length > 0 ||
      discovery.databases.length === 0
    ) {
      return config;
    }
    const current = (await readSettings()).resources?.[key];
    if (!current?.onlyServices) {
      return current ?? config;
    }
    const patch = {
      excludedDatabases: uniq([
        ...current.excludedDatabases,
        ...discovery.databases
          .filter(database => isDatabaseExcluded(current, database))
          .map(database => database.path),
      ]),
      onlyServices: null,
    };
    await writeResourceSettings(key, patch);
    return {...current, ...patch};
  }

  async function snapshotResourceDatabases(context, key, savedConfig) {
    const {groups, seen, nowMs, signal} = context;
    const outcome = {errors: [], snapshotCount: 0, hasAttempted: false};
    signal.throwIfAborted();
    const group = groups.get(key);
    if (!group) {
      outcome.errors.push('No container of this resource was found');
      return outcome;
    }
    const options = {
      config: savedConfig,
      intervalS: toIntervalSeconds(savedConfig),
    };
    const saved = context.savedResources[key];
    const savedPaths = (saved?.databases ?? [])
      .filter(database => !isDatabaseExcluded(savedConfig, database))
      .map(database => database.path);
    const isDiscoveryDue = await needsDiscovery(context, {
      savedPaths,
      scannedAt: saved?.scannedAt ?? null,
      intervalS: options.intervalS,
    });
    if (!isDiscoveryDue) {
      await applySavedRetention(context, savedPaths, options, outcome);
      return outcome;
    }
    const discovery = await discoverResource(group, context);
    context.runErrors.push(
      ...discovery.errors.map(error => `${key}: ${error}`),
    );
    await patchState({
      resources: {[key]: toScanRecord(discovery, nowMs)},
    });
    if (discovery.databases.length === 0) {
      outcome.errors.push('No SQLite database was found in its mounts');
    }
    const config = await settleOnlyServices(key, savedConfig, discovery);
    for (const database of discovery.databases) {
      if (isDatabaseExcluded(config, database) || seen.has(database.key)) {
        continue;
      }
      seen.add(database.key);
      context.retainedPaths.add(database.path);
      const result = await protectDatabase(context, database.path, {
        ...options,
        canSnapshot: true,
      });
      outcome.hasAttempted ||=
        result.snapshot !== null || result.errors.length > 0;
      outcome.snapshotCount += result.snapshot === null ? 0 : 1;
      outcome.errors.push(...result.errors);
    }
    return outcome;
  }

  async function protectResource(context, key, config) {
    let outcome;
    try {
      outcome = await snapshotResourceDatabases(context, key, config);
    } catch (error) {
      outcome = {
        errors: [describeError(error)],
        snapshotCount: 0,
        hasAttempted: true,
      };
    }
    if (outcome.hasAttempted || outcome.errors.length > 0) {
      await recordLastSnapshot(key, context.nowMs, outcome);
    }
    return outcome.errors.map(error => `${key}: ${error}`);
  }

  async function snapshotResources(context, resources) {
    let containers;
    let mountTable;
    try {
      await claimOwnedFolder(
        toLocalPath(fsRoot, context.layout.sqlite),
        context.layout.sqlite,
      );
      [containers, mountTable] = await Promise.all([
        deps.listContainers(),
        deps.readMountTable(),
      ]);
    } catch (error) {
      await failResources(
        context,
        resources,
        error,
        'SQLite snapshots skipped',
      );
      return;
    }
    const resourceContext = {
      ...context,
      groups: groupBackupResources(containers, context),
      projects: containers.map(container => container.project),
      mountTable,
      seen: new Set(),
      retainedPaths: new Set(),
    };
    for (const [key, config] of resources) {
      context.runErrors.push(
        ...(await protectResource(resourceContext, key, config)),
      );
    }
  }

  async function stageCoolify(context, coolifyBackupsPath) {
    const {layout, isWorkReady, runErrors} = context;
    try {
      const staging = await stageCoolifyBackups({
        fsRoot,
        sourcePath: coolifyBackupsPath,
        readyPath: layout.coolify,
        nowMs: context.nowMs,
        isHeld: context.isHeld,
        signal: context.signal,
        listOpenFiles: () =>
          isWorkReady
            ? listOpenFilesChecked(
                deps.listOpenFiles,
                toLocalPath(fsRoot, layout.work),
              )
            : Promise.reject(
                new Error('no work folder for the open file check'),
              ),
      });
      runErrors.push(...staging.errors);
    } catch (error) {
      runErrors.push(`Coolify staging failed: ${describeError(error)}`);
    }
  }

  async function runSteps(context, {config, resourceKey}) {
    const resources =
      resourceKey === null
        ? Object.entries(config.resources).filter(
            ([, resource]) => resource.isEnabled,
          )
        : [[resourceKey, getResourceSettings(config.resources, resourceKey)]];
    const isStaging = resourceKey === null && config.isCoolifyStagingEnabled;
    if (resources.length === 0 && !isStaging) {
      return;
    }
    let resolved;
    try {
      resolved = await resolveLayout(config);
    } catch (error) {
      await failResources(context, resources, error, 'Ready folder refused');
      return;
    }
    const {layout, coolifyBackupsPath} = resolved;
    let isWorkReady = true;
    try {
      await prepareWorkDir(fsRoot, layout);
    } catch (error) {
      isWorkReady = false;
      context.runErrors.push(`Work folder not ready: ${describeError(error)}`);
    }
    const stepContext = {
      ...context,
      layout,
      isWorkReady,
      isVolumeScanEnabled: config.isVolumeScanEnabled,
    };
    if (isStaging) {
      await stageCoolify(stepContext, coolifyBackupsPath);
    }
    if (resources.length > 0) {
      await snapshotResources(stepContext, resources);
    }
  }

  async function run({resourceKey = null, isForced = false} = {}) {
    const nowMs = now();
    const [config, current] = await Promise.all([readSettings(), readState()]);
    const hold = evaluateHold({
      lastRunAt: current.lastRunAt,
      lastFinishedAt: current.lastFinishedAt,
      holdUntil: current.holdUntil,
      nowMs,
    });
    await patchState({lastRunAt: nowMs, holdUntil: hold.holdUntil});
    const timer = startRunTimer(runTimeoutMs);
    const runErrors = [];
    const context = {
      nowMs,
      nowS: Math.floor(nowMs / 1000),
      isHeld: hold.isHeld,
      isForced,
      savedResources: current.resources,
      signal: timer.signal,
      runErrors,
    };
    try {
      await runSteps(context, {config, resourceKey});
    } catch (error) {
      runErrors.push(describeError(error));
    } finally {
      timer.stop();
    }
    const finishedAt = now();
    await patchState({
      lastFinishedAt: finishedAt,
      ...(resourceKey === null && {
        lastRun: {
          startedAt: nowMs,
          finishedAt,
          errors: runErrors.slice(0, MAX_STORED_ERRORS),
        },
      }),
    });
    return {errors: runErrors, isHeld: hold.isHeld, hasGap: hold.hasGap};
  }

  async function scan({resourceKey = null} = {}) {
    const [config, containers, mountTable] = await Promise.all([
      readSettings(),
      deps.listContainers(),
      deps.readMountTable(),
    ]);
    const {layout} = await resolveLayout(config);
    const groups = [
      ...groupBackupResources(containers, config).values(),
    ].filter(group => resourceKey === null || group.key === resourceKey);
    if (resourceKey !== null && groups.length === 0) {
      await patchState({
        resources: {[resourceKey]: {scanError: NOT_RUNNING_MESSAGE}},
      });
      return {errors: [`${resourceKey}: ${NOT_RUNNING_MESSAGE}`]};
    }
    const timer = startRunTimer(runTimeoutMs);
    const discoveryContext = {
      layout,
      mountTable,
      projects: containers.map(container => container.project),
      signal: timer.signal,
    };
    const errors = [];
    try {
      for (const group of groups) {
        const discovery = await discoverResource(group, discoveryContext);
        errors.push(...discovery.errors.map(error => `${group.key}: ${error}`));
        await patchState({
          resources: {[group.key]: toScanRecord(discovery, now())},
        });
        await settleOnlyServices(
          group.key,
          config.resources[group.key],
          discovery,
        );
      }
    } finally {
      timer.stop();
    }
    return {errors};
  }

  return {run, scan};
}
