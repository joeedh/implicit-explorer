# Implicit Explorer

A node-based editor for implicit surfaces, rendered in real time with ray marching and path tracing
on WebGPU.

- [User guide](docs/user-guide.md)
- [Node reference](docs/node-reference.md)
- [Scene language](docs/scene-language.md), for writing scenes as text
- [Development setup](docs/setup.md)
- [Architecture](docs/architecture.md)
- [Debugging guide](docs/debugging.md)
- [Plans](docs/plans/)

To try it:

```sh
git submodule update --init --recursive
pnpm --dir extern/path.ux install
pnpm install
pnpm launch
```

Then open one of the files under File > Samples.
