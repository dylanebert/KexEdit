use std::io::{self, Read, Write};

fn main() -> io::Result<()> {
    let mut source = Vec::new();
    io::stdin().read_to_end(&mut source)?;
    io::stdout().write_all(&kexedit_envelope_oracle::decode(&source))
}
