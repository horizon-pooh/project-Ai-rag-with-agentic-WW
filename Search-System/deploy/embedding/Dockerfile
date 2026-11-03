# syntax=docker/dockerfile:1
# Same source revision as the registered b11753-d8d92973c profile; Vulkan, not CUDA.
FROM ubuntu:26.04 AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential cmake ninja-build git ca-certificates libssl-dev \
    libvulkan-dev glslc spirv-headers && rm -rf /var/lib/apt/lists/*
WORKDIR /src
# Fetch history as well: llama.cpp derives its build number from the commit count.
RUN git init && git remote add origin https://github.com/ggml-org/llama.cpp.git \
    && git fetch --filter=blob:none origin d8d92973c8c21bb4dd5d592f0fec26fe2cd1e654 \
    && git checkout --detach FETCH_HEAD && git config core.abbrev 9 \
    && test "$(git rev-parse HEAD)" = d8d92973c8c21bb4dd5d592f0fec26fe2cd1e654 \
    && test "$(git rev-list --count HEAD)" = 11753
RUN cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DGGML_NATIVE=OFF -DGGML_VULKAN=ON -DLLAMA_BUILD_TESTS=OFF \
    -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF \
    && cmake --build build --target llama-server --parallel 2 \
    && mkdir /runtime && cp build/bin/llama-server /runtime/ \
    && find build -name '*.so*' -exec cp -P -t /runtime/ {} +

FROM ubuntu:26.04 AS runtime
LABEL org.opencontainers.image.source="https://github.com/ggml-org/llama.cpp" \
      org.opencontainers.image.revision="d8d92973c8c21bb4dd5d592f0fec26fe2cd1e654"
# NVIDIA driver libraries/ICD are injected from the host by Container Toolkit.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 libvulkan1 libgomp1 libssl3t64 ca-certificates \
    libglvnd0 libgl1 libglx0 libegl1 libgles2 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /runtime/ /app/
COPY runtime.py start.py health.py /app/
ENV LD_LIBRARY_PATH=/app PYTHONDONTWRITEBYTECODE=1 XDG_CACHE_HOME=/tmp
RUN /app/llama-server --version 2>&1 | grep -E 'build 11753, commit d8d92973c|11753.*d8d92973c'
USER 1000:1000
STOPSIGNAL SIGTERM
ENTRYPOINT ["python3", "/app/start.py"]
