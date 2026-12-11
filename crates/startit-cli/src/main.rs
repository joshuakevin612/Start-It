//! The program agents and git hooks run. All behaviour is in `startit_core::cli`.
use std::io::{IsTerminal, Read};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Only the pre-push hook is fed on stdin; reading it elsewhere could block forever.
    let mut input = String::new();
    if args.iter().any(|a| a == "pre-push") && !std::io::stdin().is_terminal() {
        let _ = std::io::stdin().read_to_string(&mut input);
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let (code, text) = startit_core::cli::run(&args, &input, &cwd, &|key| std::env::var(key).ok());
    if !text.is_empty() {
        if code == 0 {
            println!("{text}");
        } else {
            eprintln!("{text}");
        }
    }
    std::process::exit(code);
}
