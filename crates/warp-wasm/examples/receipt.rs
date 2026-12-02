fn main() {
    assert_eq!(warp_wasm::wf_init(), 1);
    for n in 0..3600 {
        assert_eq!(
            warp_wasm::wf_step(
                (n % 93) - 46,
                (n % 51) - 25,
                1000 + n % 300,
                i32::from(n % 3 == 0)
            ),
            1
        );
    }
    println!("{:016x}", warp_wasm::wf_get(10) as u64);
}
