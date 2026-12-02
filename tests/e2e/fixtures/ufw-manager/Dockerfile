FROM busybox:1.37.0
LABEL org.opencontainers.image.version=3.0.0
COPY --chmod=755 ufw /usr/local/bin/ufw
COPY templates /usr/local/share/ufw-manager/templates
RUN chmod o+w /usr/local/share/ufw-manager/templates/custom/insecure.tpl
COPY rules.txt /state/rules.txt
CMD ["tail", "-f", "/dev/null"]
