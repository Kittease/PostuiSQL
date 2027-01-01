# Test certificates

Made for `localhost` and valid for 100 years. The keys are public: never trust these certificates outside of the tests.

- `server.crt` is signed by `ca.crt`, whose key was not kept.
- `self-signed.crt` is signed by nobody else.
- `sha384.crt` is the same, signed with a longer hash, which channel binding then uses.
- `ed25519.crt` is the same, signed in a way that channel binding cannot use.
- `signatures/` has one certificate for each way to sign that channel binding knows. Their keys were not kept: they are only read.

To replace them, make all of them again. The hashes of `server.crt` and `sha384.crt` are in `src/pg/auth/testing.ts` and `src/pg/auth/certificate.test.ts`, with the login that is bound to the first one.

```sh
ec="-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes"
openssl req -x509 $ec -days 36500 -subj "/CN=PostuiSQL test authority" \
  -addext "basicConstraints=critical,CA:TRUE" -keyout ca.key -out ca.crt
openssl req -x509 $ec -days 36500 -subj "/CN=localhost" -CA ca.crt -CAkey ca.key \
  -addext "subjectAltName=DNS:localhost" -addext "basicConstraints=critical,CA:FALSE" \
  -keyout server.key -out server.crt
openssl req -x509 $ec -days 36500 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost" -addext "basicConstraints=critical,CA:FALSE" \
  -keyout self-signed.key -out self-signed.crt
openssl req -x509 $ec -sha384 -days 36500 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost" -addext "basicConstraints=critical,CA:FALSE" \
  -keyout sha384.key -out sha384.crt
openssl req -x509 -newkey ed25519 -nodes -days 36500 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost" -addext "basicConstraints=critical,CA:FALSE" \
  -keyout ed25519.key -out ed25519.crt
rm ca.key

sign() { openssl req -x509 -nodes -days 36500 -subj "/CN=localhost" -keyout /dev/null "$@"; }
for hash in sha1 sha256 sha384 sha512; do
  sign $ec -$hash -out signatures/ecdsa-$hash.crt
done
for hash in sha1 sha224 sha256 sha384 sha512; do
  sign -newkey rsa:1024 -$hash -out signatures/rsa-$hash.crt
done
for hash in sha1 sha256 sha384; do
  sign -newkey rsa:1024 -$hash -sigopt rsa_padding_mode:pss -out signatures/rsa-pss-$hash.crt
done
```
