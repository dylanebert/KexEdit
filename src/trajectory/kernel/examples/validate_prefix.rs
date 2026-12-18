//! Native oracle transport for malformed packed prefixes.

use kexedit_trajectory_kernel::policy::Constants;
use kexedit_trajectory_kernel::publication::{validate, Header};
use std::io::{self, BufRead};

#[path = "../validation_fixture.rs"]
mod validation_fixture;

fn main() {
    for line in io::stdin().lock().lines() {
        println!("{}", validation_fixture::run(&line.unwrap()));
    }
}
