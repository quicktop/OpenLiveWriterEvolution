//! A password that is wiped from memory when dropped and never printed.

use serde::{Deserialize, Deserializer};
use std::{fmt, ptr, sync::atomic};

#[derive(Default)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: String) -> Self {
        Secret(value)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        // Wipe the whole allocation, not only the initialized part.
        let v = unsafe { self.0.as_mut_vec() };
        let base = v.as_mut_ptr();
        for i in 0..v.capacity() {
            unsafe { ptr::write_volatile(base.add(i), 0) };
        }
        v.clear();
        atomic::compiler_fence(atomic::Ordering::SeqCst);
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

impl<'de> Deserialize<'de> for Secret {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        String::deserialize(d).map(Secret)
    }
}
