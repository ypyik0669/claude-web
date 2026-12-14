//! Claude Web. Deterministic host policy, without filesystem, clock, network or imports.
//! Compiled once, used in the server process on all platforms. No user code is loaded.
#![cfg_attr(target_arch = "wasm32", no_std)]

const MAX: usize = 64;

// ABI. Keep in sync with src/harness/kernel.ts.
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Row {
    deps: u64,
    // pending, running, waiting, done, failed, skipped, cancelled
    state: u32,
    // normal, manual, workspace-exclusive
    access: u32,
    // hold, dispatch, ask, skip
    action: u32,
    layer: u32,
}

// Keep one anonymous dependency layout. Never reuse decisions, state, or
// approvals. Entry comparison is exact, including the high 32 bits.
struct Topology {
    len: usize,
    masks: [u64; MAX],
    order: [u8; MAX],
    levels: [u8; MAX],
}
impl Topology {
    const fn empty() -> Self {
        Self {
            len: 0,
            masks: [0; MAX],
            order: [0; MAX],
            levels: [0; MAX],
        }
    }
    fn prepare(&mut self, rows: &[Row]) -> bool {
        if rows.len() == self.len
            && rows
                .iter()
                .zip(self.masks.iter())
                .all(|(r, m)| r.deps == *m)
        {
            return true;
        }
        // Leave no usable plan behind if validation stops halfway through.
        self.len = 0;
        let mut count = 0;
        // Kahn frontiers. Build the reverse dependencies only when the edges change.
        // A deep chain must not rescan all 64 entries for every single step.
        let mut children = [0u64; MAX];
        let mut unmet = [0u8; MAX];
        let mut ready = 0u64;
        for (i, r) in rows.iter().enumerate() {
            self.masks[i] = r.deps;
            let mut deps = r.deps;
            unmet[i] = deps.count_ones() as u8;
            if deps == 0 {
                ready |= 1 << i;
            }
            while deps != 0 {
                children[deps.trailing_zeros() as usize] |= 1 << i;
                deps &= deps - 1;
            }
        }
        let mut layer = 0;
        while ready != 0 {
            // Preserve stable input order within each layer. Newly freed children
            // never leapfrog siblings, even if they have smaller indices.
            let mut current = ready;

            ready = 0;
            while current != 0 {
                let i = current.trailing_zeros() as usize;
                current &= current - 1;
                self.order[count] = i as u8;
                self.levels[i] = layer;
                count += 1;
                let mut next = children[i];
                while next != 0 {
                    let j = next.trailing_zeros() as usize;
                    next &= next - 1;
                    unmet[j] -= 1;
                    if unmet[j] == 0 {
                        ready |= 1 << j;
                    }
                }
            }
            layer += 1;
        }

        if count != rows.len() {
            return false;
        }
        self.len = count;
        true
    }
}

#[cfg(test)]
fn schedule(rows: &mut [Row], limit: usize) -> i32 {
    decide(rows, limit, &mut Topology::empty())
}

// -1 = invalid graph. Other results: running, waiting, done, failed.
// A graph amendment is accepted only if the entire graph is still acyclic.
// A failed predecessor blocks only its descendants, even in reverse input order.
fn decide(rows: &mut [Row], limit: usize, topology: &mut Topology) -> i32 {
    let n = rows.len();
    if n == 0 || n > MAX || limit == 0 {
        return -1;
    }
    let all = u64::MAX >> (MAX - n);
    let (mut bad, mut done) = (0u64, 0u64);
    let mut running = 0;
    let mut exclusive = false;
    let mut waiting = false;
    for (i, r) in rows.iter_mut().enumerate() {
        r.action = 0;
        if r.deps & !all != 0 || r.access > 2 || r.state > 6 {
            return -1;
        }
        match r.state {
            1 => {
                running += 1;
                exclusive |= r.access == 2;
            }
            2 => waiting = true,
            3 => done |= 1 << i,
            4..=6 => bad |= 1 << i,
            _ => {}
        }
    }
    if (exclusive && running > 1) || !topology.prepare(rows) {
        return -1;
    }
    for &index in &topology.order[..n] {
        let i = index as usize;
        let r = &mut rows[i];
        r.layer = topology.levels[i] as u32;
        if (1..=3).contains(&r.state) && r.deps & !done != 0 {
            return -1;
        }
        if r.state == 0 {
            if r.deps & bad != 0 {
                r.action = 3;
                bad |= 1 << i;
            } else if r.deps & !done == 0 {
                if r.access == 1 {
                    r.action = 2;
                    waiting = true;
                } else if !exclusive && running < limit && (r.access == 0 || running == 0) {
                    r.action = 1;
                    running += 1;
                    exclusive = r.access == 2;
                }
            }
        }
    }
    if running > 0 {
        0
    } else if waiting {
        1
    } else if done == all {
        2
    } else if (done | bad) == all {
        3
    } else {
        -1
    }
}

// Only host events may commit transitions. The model never chooses an executable,
// an authorization, a budget, a successor id or an exit status.
#[no_mangle]
pub extern "C" fn transition(
    event: u32,
    edit: u32,
    repairs: u32,
    repair_limit: u32,
    repeated: u32,
) -> u32 {
    let redo = if repeated != 0 || repairs >= repair_limit {
        0
    } else if edit != 0 {
        6
    } else {
        7
    };
    match event {
        0 => 1,                 // plan -> expand
        1 => 2,                 // research joined -> produce
        2 if edit == 0 => 5,    // answer -> review
        3 if edit != 0 => 3,    // proposal -> human decision
        4 if edit != 0 => 4,    // approved and applied -> check
        5 if edit != 0 => 5,    // verified -> review
        6 if edit != 0 => redo, // test failure -> repair or stop
        7 => 8,                 // independent review accepted -> deliver
        8 => redo,              // review rejected -> research / repair or stop
        9 if edit != 0 => redo, // human requests a revision
        // A citation checked on disk can challenge a rejection only within
        // the repair already charged. It cannot reapply a patch or deliver.
        10 if edit != 0 && repairs > 0 && repairs <= repair_limit => 5,
        _ => 0, // unknown, interrupted or refused -> stop
    }
}

// Maximums include reserved in-flight work. Missing token accounting must not
// silently renew a budget. Waiting for a human does not spend active time.
#[no_mangle]
pub extern "C" fn admit(
    used: u32,
    max_calls: u32,
    tokens: u32,
    cap: u32,
    unknown: u32,
    elapsed: u32,
    max_ms: u32,
) -> u32 {
    if used >= max_calls {
        1
    } else if cap != 0 && unknown != 0 {
        2
    } else if cap != 0 && tokens >= cap {
        3
    } else if elapsed >= max_ms {
        4
    } else {
        0
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    // One synchronous, non-reentrant call per decision. The module imports
    // nothing. Only the fixed-size exchange buffer can be addressed by the ABI.
    static mut PLAN: Topology = Topology::empty();
    static mut ROWS: [Row; MAX] = [Row {
        deps: 0,
        state: 0,
        access: 0,
        action: 0,
        layer: 0,
    }; MAX];
    #[no_mangle]
    pub extern "C" fn table() -> *mut Row {
        core::ptr::addr_of_mut!(ROWS).cast()
    }
    #[no_mangle]
    pub extern "C" fn dispatch(len: usize, limit: usize) -> i32 {
        if len > MAX {
            return -1;
        }
        // SAFETY: the pointer is aligned, len <= MAX, execution is single-threaded.
        let rows = unsafe { core::slice::from_raw_parts_mut(table(), len) };
        // SAFETY: PLAN is separate from ROWS. With no imports, guest code
        // cannot call back into dispatch while the mutable borrow is live.
        let plan = unsafe { &mut *core::ptr::addr_of_mut!(PLAN) };
        decide(rows, limit, plan)
    }
    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! {
        core::arch::wasm32::unreachable()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(deps: u64, state: u32, access: u32) -> Row {
        Row {
            deps,
            state,
            access,
            ..Default::default()
        }
    }
    #[test]
    fn fork_join() {
        let mut v = [row(0, 3, 0), row(1, 0, 0), row(1, 0, 0), row(6, 0, 0)];
        assert_eq!(schedule(&mut v, 2), 0);
        assert_eq!(v.map(|r| r.action), [0, 1, 1, 0]);
        assert_eq!(v[3].layer, 2);
        v[1].state = 4;
        v[2].state = 3;
        assert_eq!(schedule(&mut v, 1), 3);
        assert_eq!(v[3].action, 3);
    }
    #[test]
    fn exclusive_and_approval() {
        let mut v = [row(0, 0, 2), row(0, 0, 0), row(0, 0, 1)];
        assert_eq!(schedule(&mut v, 6), 0);
        assert_eq!(v.map(|r| r.action), [1, 0, 2]);
    }
    #[test]
    fn malformed() {
        assert_eq!(schedule(&mut [row(2, 0, 0), row(1, 0, 0)], 1), -1);
        assert_eq!(schedule(&mut [row(2, 0, 0)], 1), -1);
        assert_eq!(schedule(&mut [row(1, 0, 0)], 1), -1);
        assert_eq!(schedule(&mut [row(0, 0, 0); 64], 1), 0);
        assert_eq!(core::mem::size_of::<Row>(), 24);
    }
    #[test]
    fn limits() {
        assert_eq!(transition(6, 1, 0, 1, 0), 6);
        assert_eq!(transition(6, 1, 0, 1, 1), 0);
        assert_eq!(transition(6, 1, 1, 1, 0), 0);
        assert_eq!(transition(4, 0, 0, 1, 0), 0);
        assert_eq!(transition(10, 1, 1, 1, 0), 5);
        assert_eq!(transition(10, 1, 0, 1, 0), 0);
        assert_eq!(transition(10, 0, 1, 1, 0), 0);
        assert_eq!(transition(10, 1, 2, 1, 0), 0);
        assert_eq!(admit(10, 10, 0, 100, 0, 0, 1), 1);
        assert_eq!(admit(0, 10, 0, 100, 1, 0, 1), 2);
    }
}
