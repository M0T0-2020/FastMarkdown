use md_core::AppCore;

fn main() {
    let core = match AppCore::with_default_db() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Failed to initialize FastMarkdown Core: {e}");
            std::process::exit(1);
        }
    };

    if let Err(e) = md_mcp::run_stdio_server(&core) {
        eprintln!("MCP stdio server error: {e}");
        std::process::exit(1);
    }
}
