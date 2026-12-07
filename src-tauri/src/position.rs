//! Window placement next to the notification area. Pure functions on physical
//! pixel rectangles so every screen layout can be unit tested.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub fn right(&self) -> i32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> i32 {
        self.y + self.h
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskbarEdge {
    Bottom,
    Top,
    Left,
    Right,
    /// Auto-hidden taskbar: the work area equals the monitor.
    Hidden,
}

/// Finds the taskbar edge by comparing the monitor with its work area.
pub fn taskbar_edge(monitor: Rect, work: Rect) -> TaskbarEdge {
    if work.bottom() < monitor.bottom() {
        TaskbarEdge::Bottom
    } else if work.y > monitor.y {
        TaskbarEdge::Top
    } else if work.x > monitor.x {
        TaskbarEdge::Left
    } else if work.right() < monitor.right() {
        TaskbarEdge::Right
    } else {
        TaskbarEdge::Hidden
    }
}

/// Largest window height allowed: 70 % of the work area.
pub fn max_height(work: Rect) -> i32 {
    (work.h as f64 * 0.7).floor() as i32
}

/// Top-left corner of the window, in the work area corner closest to the
/// notification area, `margin` pixels from the edges. The result always keeps
/// the window inside the work area.
pub fn window_position(monitor: Rect, work: Rect, win_w: i32, win_h: i32, margin: i32) -> (i32, i32) {
    let w = win_w.min(work.w);
    let h = win_h.min(work.h);
    let left = work.x + margin;
    let right = work.right() - margin - w;
    let top = work.y + margin;
    let bottom = work.bottom() - margin - h;
    let (x, y) = match taskbar_edge(monitor, work) {
        TaskbarEdge::Bottom | TaskbarEdge::Right | TaskbarEdge::Hidden => (right, bottom),
        TaskbarEdge::Top => (right, top),
        // The notification area sits at the bottom of a vertical taskbar.
        TaskbarEdge::Left => (left, bottom),
    };
    (
        x.clamp(work.x, (work.right() - w).max(work.x)),
        y.clamp(work.y, (work.bottom() - h).max(work.y)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREENS: &[(i32, i32)] = &[(1920, 1080), (2560, 1440), (2560, 1080), (3440, 1440), (1280, 720)];
    const SCALES: &[f64] = &[1.0, 1.25, 1.5];

    fn monitor(origin_x: i32, w: i32, h: i32) -> Rect {
        Rect { x: origin_x, y: 0, w, h }
    }

    fn work_area(m: Rect, edge: TaskbarEdge, bar: i32) -> Rect {
        match edge {
            TaskbarEdge::Bottom => Rect { h: m.h - bar, ..m },
            TaskbarEdge::Top => Rect { y: m.y + bar, h: m.h - bar, ..m },
            TaskbarEdge::Left => Rect { x: m.x + bar, w: m.w - bar, ..m },
            TaskbarEdge::Right => Rect { w: m.w - bar, ..m },
            TaskbarEdge::Hidden => m,
        }
    }

    fn inside(r: Rect, outer: Rect) -> bool {
        r.x >= outer.x && r.y >= outer.y && r.right() <= outer.right() && r.bottom() <= outer.bottom()
    }

    #[test]
    fn every_layout_stays_inside_work_area() {
        let edges = [TaskbarEdge::Bottom, TaskbarEdge::Top, TaskbarEdge::Left, TaskbarEdge::Right, TaskbarEdge::Hidden];
        for &(sw, sh) in SCREENS {
            for &scale in SCALES {
                // A monitor on the left of the primary one has negative coordinates.
                for origin in [0, -sw] {
                    for edge in edges {
                        let m = monitor(origin, sw, sh);
                        let bar = (48.0 * scale) as i32;
                        let work = work_area(m, edge, bar);
                        let win_w = (450.0 * scale) as i32;
                        let win_h = ((600.0 * scale) as i32).min(max_height(work));
                        let margin = (12.0 * scale) as i32;
                        let (x, y) = window_position(m, work, win_w, win_h, margin);
                        let win = Rect { x, y, w: win_w, h: win_h };
                        assert!(inside(win, work), "{sw}x{sh} @{scale} origin {origin} {edge:?}: {win:?} not in {work:?}");
                        assert_eq!(taskbar_edge(m, work), edge);
                    }
                }
            }
        }
    }

    #[test]
    fn bottom_taskbar_puts_window_bottom_right() {
        let m = monitor(0, 1920, 1080);
        let work = work_area(m, TaskbarEdge::Bottom, 48);
        assert_eq!(window_position(m, work, 450, 300, 12), (1920 - 12 - 450, 1032 - 12 - 300));
    }

    #[test]
    fn top_taskbar_puts_window_top_right() {
        let m = monitor(0, 2560, 1440);
        let work = work_area(m, TaskbarEdge::Top, 48);
        assert_eq!(window_position(m, work, 450, 300, 12), (2560 - 12 - 450, 48 + 12));
    }

    #[test]
    fn left_taskbar_puts_window_bottom_left() {
        let m = monitor(0, 3440, 1440);
        let work = work_area(m, TaskbarEdge::Left, 60);
        assert_eq!(window_position(m, work, 450, 300, 12), (60 + 12, 1440 - 12 - 300));
    }

    #[test]
    fn max_height_fits_small_screens() {
        let m = monitor(0, 1280, 720);
        let work = work_area(m, TaskbarEdge::Bottom, 48);
        assert_eq!(max_height(work), 470);
    }

    #[test]
    fn oversized_window_is_clamped() {
        let m = monitor(0, 1280, 720);
        let work = work_area(m, TaskbarEdge::Bottom, 48);
        let (x, y) = window_position(m, work, 2000, 2000, 12);
        assert_eq!((x, y), (0, 0));
    }
}
