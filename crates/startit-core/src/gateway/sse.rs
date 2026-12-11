//! Minimal server-sent events reader: yields the `data:` payload of each event.
#[derive(Default)]
pub struct Parser {
    buf: Vec<u8>,
    data: Vec<String>,
}

impl Parser {
    /// Feed raw bytes. Splitting happens on newlines, so multibyte characters stay whole.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        while let Some(end) = self.buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\r', '\n']);
            if line.is_empty() {
                if !self.data.is_empty() {
                    out.push(self.data.join("\n"));
                    self.data.clear();
                }
            } else if let Some(d) = line.strip_prefix("data:") {
                self.data.push(d.strip_prefix(' ').unwrap_or(d).to_string());
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_arbitrary_chunking() {
        let input = "event: x\r\ndata: héllo\r\n\r\ndata: two\n\n".as_bytes();
        let mut p = Parser::default();
        let got: Vec<String> = input.chunks(1).flat_map(|c| p.push(c)).collect();
        assert_eq!(got, ["héllo", "two"]);
    }
}
