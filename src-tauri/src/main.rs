#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = doi_lib::ssh_askpass::maybe_run() {
        std::process::exit(code);
    }
    if std::env::args().nth(1).as_deref() == Some("control") {
        std::process::exit(doi_lib::control_cli::run(
            std::env::args().skip(2).collect(),
        ));
    }
    // doi fork: Yab browser locked to one Yab space (stdio MCP proxy).
    if std::env::args().nth(1).as_deref() == Some("yab-mcp") {
        std::process::exit(doi_lib::yab_mcp::run(std::env::args().skip(2).collect()));
    }
    if std::env::args().nth(1).as_deref() == Some("app") {
        std::process::exit(doi_lib::control_cli::run_app(
            std::env::args().skip(2).collect(),
        ));
    }
    doi_lib::run()
}
