# Test certificates

Made for `localhost` and valid for 100 years. The keys are public: never trust these certificates outside of the tests.

- `server.crt` is signed by `ca.crt`, whose key was not kept.
- `self-signed.crt` is signed by nobody else.

To replace them, make all of them again:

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
rm ca.key
```
