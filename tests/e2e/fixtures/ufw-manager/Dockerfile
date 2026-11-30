FROM busybox:1.37.0
COPY --chmod=755 ufw /usr/local/bin/ufw
COPY templates /usr/local/share/ufw-manager/templates
COPY rules.txt /state/rules.txt
CMD ["tail", "-f", "/dev/null"]
