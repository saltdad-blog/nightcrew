# Rotting Service

A small HTTP service that answers `/healthz` and nothing else. It exists so that
documentation drift can happen to it the way it happens to real repositories.

## Quick start

```bash
npm install
npm run demo
```

Then open <http://localhost:3000/healthz> and you should see `{"ok":true}`.

You can also start it directly and pick a port:

```bash
node src/server.js --port 8080
```

Runtime behaviour is described in the
[operations guide](docs/ops.md#configuraton). For releases, read the
[deployment notes](docs/deploy.md) and the diagram below.

![Service diagram](docs/architecture.png)

## Releases

The changelog lives in [CHANGELOG.md](CHANGELOG.md#v120).

## Tests

```bash
npm test
```
