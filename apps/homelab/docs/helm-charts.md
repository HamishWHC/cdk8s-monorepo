# Helm charts

Third-party Helm charts are installed by Flux's helm-controller, not rendered by cdk8s (`helm template` at synth time). My cdk8s app only emits Flux resources, which kapp applies with everything else.

## How a chart is installed

- `src/charts/system/flux.ts` installs Flux's source-controller and helm-controller from Flux's release manifest. Nothing else from Flux runs (no kustomize-controller: deploys are still `just deploy`).
- A chart uses the `HelmRelease` construct (`src/constructs/helm-release.ts`), with a chart repository URL or an OCI chart URL, a version and values. Classic repositories get one shared `HelmRepository` in `flux-system`; OCI charts get their own `OCIRepository`.
- **CRDs come with the component they belong to**, in its own chart. Most charts apply them as plain manifests, an `Include` of the upstream CRD manifest, with Helm told to skip them (`crds: Skip`), so kapp applies them before anything that uses them. CloudNativePG only publishes its CRDs inside its full install manifest, so its chart filters that `Include` down to the CRDs. Longhorn's Helm chart has no way to leave its CRDs out, so Helm installs them, and Longhorn resources are ordered after its release like webhook-validated ones (below).

## Ordering

- kapp waits for each `HelmRelease` (and its source) to be ready, using the wait rule in Flux's chart, so `just deploy` finishes once every chart is installed.
- Resources that a release's webhook validates are applied only after that release: `SystemChartsConstruct.orderAfterReleases` uses `after()` to add kapp change rules, e.g. for every cert-manager and CloudNativePG resource.

## Cilium and the host network

Cilium is the CNI, so it's installed by Flux like every other chart, which means Flux has to work before Cilium does. Until then, pods get no network, and with kube-proxy disabled not even the Kubernetes Service works. So the two Flux controllers run on the host network:

- they reach the API server through KubePrism (`localhost:7445`), as Cilium does;
- they resolve names with the node's resolver (`dnsPolicy: Default`);
- they tolerate not-ready nodes;
- helm-controller fetches charts from source-controller at its node's address;
- their ports are moved to 9790–9794, so they don't clash with each other or anything else on the node;
- `flux-system` is labelled privileged for PodSecurity.
