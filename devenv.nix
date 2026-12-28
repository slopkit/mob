{ pkgs, ... }:
{
  # Rust comes from rustup and rust-toolchain.toml; devenv runs Postgres.
  packages = [ pkgs.postgresql_17 ];

  services.postgres = {
    enable = true;
    package = pkgs.postgresql_17;
    listen_addresses = "127.0.0.1";
    port = 55432;
    initialDatabases = [{ name = "community"; user = "community"; pass = "community"; }];
    initialScript = "ALTER USER community CREATEDB;";
    # Every #[sqlx::test] creates a database, and CREATE DATABASE fsyncs a
    # whole template: with durability on, `cargo test` takes 190-240 s instead
    # of 5 s. A power cut can cost this database, which only holds dev data.
    settings = {
      fsync = false;
      synchronous_commit = false;
      full_page_writes = false;
    };
  };

  env.DATABASE_URL = "postgres://community:community@127.0.0.1:55432/community";
  env.PORT = "3000";
}
