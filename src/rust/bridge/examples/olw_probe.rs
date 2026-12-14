use olw_bridge::Buffer;

#[no_mangle]
pub unsafe extern "C" fn olw_echo(input: *const u8, len: usize, out: *mut Buffer) -> i32 {
    unsafe { olw_bridge::invoke(input, len, out, |bytes| Ok(bytes.to_vec())) }
}

#[no_mangle]
pub unsafe extern "C" fn olw_release(out: *mut Buffer) {
    unsafe { olw_bridge::release(out) }
}
