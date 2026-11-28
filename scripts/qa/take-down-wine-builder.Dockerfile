FROM node@sha256:8f693eaa7e0a8e71560c9a82b55fd54c2ae920a2ba5d2cde28bac7d1c01c9ba5
RUN apt-get update -qq && apt-get install -y --no-install-recommends wine=8.0~repack-4 wine64=8.0~repack-4 libwine=8.0~repack-4 && rm -rf /var/lib/apt/lists/*
ENV WINEDEBUG=-all
