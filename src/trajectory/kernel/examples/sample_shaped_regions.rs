//! Native oracle driver: reads decoded fields, never precomputed samples.

use kexedit_trajectory_kernel::shaped_oracle::{decode, render};
use std::io::{self, Read};

fn main() {
    let mut data = String::new();
    io::stdin().read_to_string(&mut data).unwrap();
    match decode(&data) {
        Ok(regions) => print!("{}", render(&regions, &regions.resolve().unwrap())),
        Err(error) => println!("error {error}"),
    }
}
