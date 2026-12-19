{
  violations = [
    { policy = "cargo-deny/unattributed"; subject = "Cargo.toml"; digest = "5f212ed33d141136840fb5e4ac3be4b84f65ec0d5885cf73e81be5c2e6b883ec"; }
    { policy = "cargo-deny/unmaintained"; subject = "Cargo.toml"; digest = "be6b61ef7cb776c9667f68903312438ef3ed203e611b0d5bca14f1e0c0cd605a"; }
    { policy = "cargo-deny/vulnerability"; subject = "Cargo.toml"; digest = "7f3d20daed92a9f052113f5230cc090427a27c05a306a18c90e4adf03cbb63a9"; }
    { policy = "clippy/clippy::expect_used"; subject = "build.rs"; digest = "60813070e51809b6aedaaf5e1a0330d1ec096b6da93ed9cf11f12734f4d134f1"; }
    { policy = "clippy/clippy::unwrap_used"; subject = "build.rs"; digest = "02f4cd898dd21b71b9f916904a0510ef427d3f2c94857859357958b527b5fe8b"; }
    { policy = "deadnix/unused-lambda-pattern"; subject = "nix/release/flake.nix"; digest = "77ab1396afbcad994a1b96bc681b4b4f60f4c6bfdc1167185bd7143681faab13"; }
    { policy = "nixfmt/nixfmt"; subject = "devenv.nix"; digest = "847af81eb502dbeac504b80a46462bf5409c2cd3a77b2e0ae3b716d920b64a94"; }
    { policy = "nixfmt/nixfmt"; subject = "nix/release/flake.nix"; digest = "ae1b3441d8dbd025065af7fd462f69d631aad4c730eb0b4c6354c9d19d371119"; }
  ];
}
