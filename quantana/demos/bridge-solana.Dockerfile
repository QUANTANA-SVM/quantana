FROM debian:bookworm-slim AS release
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl bzip2 \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL --retry 3 https://github.com/anza-xyz/agave/releases/download/v4.2.2/solana-release-x86_64-unknown-linux-gnu.tar.bz2 -o /tmp/agave.tar.bz2 \
    && echo '5fc8684f7430038105fde953d4308ed56addf627f658daa61709f345448247ee  /tmp/agave.tar.bz2' | sha256sum -c - \
    && tar -xjf /tmp/agave.tar.bz2 -C /tmp solana-release/bin/solana-test-validator

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends libssl3 libudev1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=release /tmp/solana-release/bin/solana-test-validator /usr/local/bin/
ENTRYPOINT ["solana-test-validator"]
