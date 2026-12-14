//! Shared byte-buffer ABI for Writer's in-process x86 DLLs.
//! Each DLL exports its own release function. Never free across modules.

use std::{panic::catch_unwind, ptr, slice};

#[repr(C)]
pub struct Buffer {
    pub data: *mut u8,
    pub len: usize,
}

const EMPTY: Buffer = Buffer { data: ptr::null_mut(), len: 0 };

/// Zero means success. Negative codes indicate invalid arguments or a panic.
/// Positive codes are reserved for domain failures. Never retry writes based on this code.
///
/// # Safety
/// Input must be readable for len bytes and immutable during the call.
/// Output must point to a distinct writable Buffer with no outstanding allocation.
pub unsafe fn invoke(
    input: *const u8, len: usize, output: *mut Buffer,
    run: impl FnOnce(&[u8]) -> Result<Vec<u8>, i32> + std::panic::UnwindSafe,
) -> i32 {
    if output.is_null() { return -1; }
    unsafe { output.write(EMPTY) };
    if len > isize::MAX as usize || (len != 0 && input.is_null()) { return -1; }
    let bytes = if len == 0 { &[] } else { unsafe { slice::from_raw_parts(input, len) } };
    match catch_unwind(|| run(bytes).map(Vec::into_boxed_slice)) {
        Ok(Ok(result)) => {
            if !result.is_empty() {
                let len = result.len();
                let data = Box::into_raw(result) as *mut u8;
                unsafe { output.write(Buffer { data, len }) };
            }
            0
        }
        Ok(Err(code)) => code.max(1),
        Err(_) => -2,
    }
}

/// # Safety
/// Pass the original, unmodified Buffer returned by this DLL, by reference.
/// No caller may retain a pointer into it after this call.
pub unsafe fn release(output: *mut Buffer) {
    if output.is_null() { return; }
    let old = unsafe { output.replace(EMPTY) };
    if !old.data.is_null() {
        unsafe { drop(Box::from_raw(ptr::slice_from_raw_parts_mut(old.data, old.len))) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_never_return_a_buffer() {
        let mut out = EMPTY;
        unsafe {
            assert_eq!(invoke(ptr::null(), 1, &mut out, |_| unreachable!()), -1);
            assert_eq!(invoke(ptr::null(), 0, &mut out, |_| Err(7)), 7);
            assert_eq!(invoke(ptr::null(), 0, &mut out, |_| panic!("test")), -2);
            assert!(out.data.is_null());
            assert_eq!(out.len, 0);
        }
    }

    #[test]
    fn binary_output_is_owned_and_release_clears_the_handle() {
        let mut out = EMPTY;
        unsafe {
            assert_eq!(invoke(ptr::null(), 0, &mut out, |_| Ok(vec![0, 255])), 0);
            assert_eq!(slice::from_raw_parts(out.data, out.len), &[0, 255]);
            release(&mut out);
            release(&mut out);
            assert!(out.data.is_null());
            assert_eq!(out.len, 0);
        }
    }
}
