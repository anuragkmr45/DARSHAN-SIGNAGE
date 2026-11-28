# Player dependency reproducibility

Use Node 20 (the component `.nvmrc` and package engines) and `npm ci` from `darshan-player`. `package-lock.json` is the authoritative lock for installation, builds, tests and packaging. Do not use an unconstrained `npm install` to repair a CI failure.

The tracked `pnpm-lock.yaml` is historical and obsolete for this component. It predates the pinned LiveKit client and cannot install the current package.json using frozen pnpm mode. It is retained unchanged as historical dependency evidence; it is not an alternate supported install workflow. A later removal can be reviewed separately.

## Adoption provenance — 2026-11-28

The implementation branch adopted the existing ignored lock from `/home/hexmon/Desktop/DARSHAN-SIGNAGE/darshan-player/package-lock.json` without regenerating or changing its resolved package versions. Source and copied lock SHA-256:

`eda7fb4c6b8d6e0f5c5573835c63ea710375e3a242d96b96242df857f51db1ed`

Before copying, both `dependencies` and `devDependencies` specifier maps in the npm lock root were compared with the implementation branch's package.json and matched exactly. `livekit-client` resolves to the existing exact application pin `2.23.0`, with registry integrity `sha512-j9Kg86nJjBjNFUD+ukp2jwMCGa0k+YD5gU//RzAM+ZY3pbG631QCte7fQjwqWMmtBzhDJL9nKYuOLMv/9IbAxg==`. No direct dependency specifier or resolved package version was changed by adopting this lock.

This records dependency provenance, not release security or native-runtime acceptance. Engine warnings, installation failures and actual build/test results belong in the dated Take Down execution evidence.
