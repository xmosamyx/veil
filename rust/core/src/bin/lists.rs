//! Compiles the blocklists into lists/engine.bin. Usage: lists <folder with .txt lists> <output file>
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let text = ["easylist.txt", "easyprivacy.txt"].map(|f| std::fs::read_to_string(format!("{}/{f}", a[1])).expect(f)).join("\n");
    let bin = veil_core::rules::Blocker::from_lists(text).save();
    std::fs::write(&a[2], &bin).expect("write");
    println!("{}: {:.1} MB", a[2], bin.len() as f64 / 1048576.0);
}
