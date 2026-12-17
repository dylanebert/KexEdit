use std::io::{self, Read, Write};

fn main() -> io::Result<()> {
    let mut source = Vec::new();
    io::stdin().read_to_end(&mut source)?;
    let reply = match std::env::args().nth(1).as_deref() {
        None => kexedit_envelope_oracle::decode(&source),
        Some("roundtrip_legacy") => kexedit_envelope_oracle::qualify_legacy(&source),
        Some("roundtrip_v5") => kexedit_envelope_oracle::qualify_v5(&source),
        Some("roundtrip_v6") => kexedit_envelope_oracle::qualify_v6(&source),
        Some("edit_ride") => kexedit_envelope_oracle::qualify_edit(&source),
        Some(_) => return Err(io::ErrorKind::InvalidInput.into()),
    };
    io::stdout().write_all(&reply)
}
