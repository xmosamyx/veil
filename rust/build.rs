// Both versions of Veil share the version number in package.json.
fn main() {
    println!("cargo:rerun-if-changed=../package.json");
    let all = std::fs::read_to_string("../package.json").expect("package.json");
    let v = all.split("\"version\": \"").nth(1).and_then(|s| s.split('"').next()).expect("a version in package.json");
    println!("cargo:rustc-env=VEIL_VERSION={v}");
}
