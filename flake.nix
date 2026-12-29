{
  description = "cdk8s-monorepo: the libraries and my homelab";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "aarch64-darwin"
        "x86_64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      # talosctl must match the cluster's Talos version (apps/homelab/talos/cluster.yaml; render.sh checks), and nixpkgs
      # lags behind, so this is upstream's release binary. To bump: change the version, and convert each asset's hash
      # from the release's sha256sum.txt with `nix hash convert --hash-algo sha256 --to sri <hex>`.
      talosctl =
        pkgs:
        let
          version = "1.15.0";
          assets = {
            aarch64-darwin = {
              name = "darwin-arm64";
              hash = "sha256-CRKKvcAiEa1G/0Bh/ds15nf4mbActNJ+uIApoKn+iOY=";
            };
            x86_64-darwin = {
              name = "darwin-amd64";
              hash = "sha256-FZ17wW7RvxZ7aVu/RSA3KT2c3FsSYhsi/zt2ZubUtKc=";
            };
            aarch64-linux = {
              name = "linux-arm64";
              hash = "sha256-A597gx2ruWp4EdnnMwqXTpy/Ftbm+BQGpUsaR+wUY5k=";
            };
            x86_64-linux = {
              name = "linux-amd64";
              hash = "sha256-YJ3jTQSE34bt1wx1tnGOXecmDxHKe1XNaLxinY/M2No=";
            };
          };
          asset = assets.${pkgs.stdenv.hostPlatform.system};
        in
        pkgs.stdenvNoCC.mkDerivation {
          pname = "talosctl";
          inherit version;
          src = pkgs.fetchurl {
            url = "https://github.com/siderolabs/talos/releases/download/v${version}/talosctl-${asset.name}";
            inherit (asset) hash;
          };
          dontUnpack = true;
          nativeBuildInputs = [ pkgs.installShellFiles ];
          installPhase = ''
            install -Dm755 $src $out/bin/talosctl
            installShellCompletion --cmd talosctl \
              --bash <($out/bin/talosctl completion bash) \
              --zsh <($out/bin/talosctl completion zsh) \
              --fish <($out/bin/talosctl completion fish)
          '';
          doInstallCheck = true;
          installCheckPhase = ''
            $out/bin/talosctl version --client --short | grep -q "v${version}"
          '';
        };
    in
    {
      packages = forAllSystems (pkgs: {
        talosctl = talosctl pkgs;
      });

      # `nix develop` (or direnv's `use flake`). Docker itself isn't here: the local cluster needs a running daemon,
      # which comes with Docker Desktop, OrbStack or similar, along with its CLI.
      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShellNoCC {
          packages = [
            # The repo. pnpm downloads the version package.json asks for if this one is older (devEngines).
            pkgs.nodejs_24
            pkgs.pnpm
            pkgs.just

            # Deploying: cdk8s-local and the homelab's `just deploy`.
            pkgs.kubectl
            pkgs.kubernetes-helm
            pkgs.kapp
            pkgs.kbld
            # The 1Password token bootstrap (apps/homelab/scripts/bootstrap-secrets.sh). Its 1Password provider uses `op`,
            # which isn't here: it comes with the 1Password app, whose desktop integration it signs in through.
            pkgs.secretspec

            # Talos: apps/homelab/talos/render.sh and the justfile.
            (talosctl pkgs)
            pkgs.sops
            pkgs.age
            pkgs.yq-go
            pkgs.jq
            pkgs.curl
          ];
        };
      });
    };
}
