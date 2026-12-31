# OpenSSL

Thank you to the OpenSSL Project and its contributors. The Android client distributes OpenSSL shared libraries under the Apache License 2.0. The OpenSSL license and attribution accompany this notice.

The reference Android build uses [OpenSSL 3.5.10](https://github.com/openssl/openssl/releases/tag/openssl-3.5.10). Its Android ARM64 build configuration adds the `_3` library name suffix that Qt expects and preserves the upstream `OPENSSL_` symbol version prefix.
