FROM rust:1.98.1-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    clang cmake git libclang-dev libssl-dev libudev-dev pkg-config \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY . .
ARG BUILD_JOBS=4
ENV CARGO_PROFILE_DEV_DEBUG=0
RUN cargo build --locked --jobs "${BUILD_JOBS}" -p agave-validator -p quantana \
    --bin solana-test-validator --bin quantana

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libssl3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/debug/solana-test-validator /usr/local/bin/solana-test-validator
COPY --from=build /src/target/debug/quantana /usr/local/bin/quantana
COPY quantana/local/start.sh /usr/local/bin/quantana-node
ENV QTA_VALIDATOR=/usr/local/bin/solana-test-validator QTA_LEDGER_DIR=/state/ledger
VOLUME ["/state"]
EXPOSE 8899 8900
ENTRYPOINT ["/usr/local/bin/quantana-node"]
