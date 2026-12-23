// Touch controls for devices without hover: a virtual joystick (movement /
// steering), drag-to-look on the canvas, and buttons for jump/ascend, car,
// fly and time of day. The stick and buttons feed the same key state the
// keyboard uses, so walk / fly / car all work unchanged.
//
// Built on touch events (not pointer events) with per-touch identifiers:
// multi-touch is the norm here - one finger on the stick, another on a button,
// another dragging the view - and touch events track each touch reliably.
//
// The controls are only visible on `@media (hover: none)` devices (see
// style.css); wiring them up on desktop is harmless.

export function setupTouch({ player, canvas, onMenu = null }) {
  const root = document.getElementById("touch-controls");
  if (!root) return null;

  const keys = player.keys;

  // ---- joystick
  const stick = root.querySelector("#touch-stick");
  const knob = root.querySelector("#touch-knob");
  const R = 52; // knob travel radius, px
  const DEAD = 0.3;
  let stickTouch = null,
    cx = 0,
    cy = 0;

  const moveKeys = (x, y) => {
    const set = (code, on) => (on ? keys.add(code) : keys.delete(code));
    set("KeyW", y < -DEAD);
    set("KeyS", y > DEAD);
    set("KeyA", x < -DEAD);
    set("KeyD", x > DEAD);
    // full deflection = sprint (and fly boost)
    set("ShiftLeft", Math.hypot(x, y) > 0.92);
  };
  const moveStick = (t) => {
    let dx = t.clientX - cx,
      dy = t.clientY - cy;
    const l = Math.hypot(dx, dy);
    if (l > R) {
      dx *= R / l;
      dy *= R / l;
    }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    moveKeys(dx / R, dy / R);
  };
  const releaseStick = () => {
    stickTouch = null;
    knob.style.transform = "";
    moveKeys(0, 0);
  };
  stick.addEventListener(
    "touchstart",
    (e) => {
      e.preventDefault();
      if (stickTouch !== null) return;
      const t = e.changedTouches[0];
      stickTouch = t.identifier;
      const rect = stick.getBoundingClientRect();
      cx = rect.left + rect.width / 2;
      cy = rect.top + rect.height / 2;
      moveStick(t);
    },
    { passive: false },
  );
  // moves and releases are tracked document-wide: the finger easily leaves
  // the small stick element while dragging
  document.addEventListener(
    "touchmove",
    (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== stickTouch) continue;
        moveStick(t);
        e.preventDefault();
      }
    },
    { passive: false },
  );
  const endStick = (e) => {
    for (const t of e.changedTouches)
      if (t.identifier === stickTouch) releaseStick();
  };
  document.addEventListener("touchend", endStick);
  document.addEventListener("touchcancel", endStick);

  // ---- action buttons
  for (const btn of root.querySelectorAll(".tbtn")) {
    const action = btn.dataset.action;
    const down = () => {
      btn.classList.add("active");
      if (action === "jump") keys.add("Space");
      else if (action === "down") keys.add("KeyC");
      else if (action === "menu") onMenu?.();
      else if (action === "car") player.onAction?.("KeyV");
      else if (action === "fly") player.toggleFly();
      else if (action === "sky") player.onAction?.("KeyN");
    };
    const up = () => {
      btn.classList.remove("active");
      if (action === "jump") keys.delete("Space");
      if (action === "down") keys.delete("KeyC");
    };
    btn.addEventListener("touchstart", (e) => { e.preventDefault(); down(); }, { passive: false });
    btn.addEventListener("touchend", up);
    btn.addEventListener("touchcancel", up);
    // mouse / pen still works on hybrid devices (touch is handled above)
    btn.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch") down();
    });
    btn.addEventListener("pointerup", up);
  }

  // ---- drag to look on the canvas
  let lookId = null,
    lastX = 0,
    lastY = 0;
  canvas.addEventListener(
    "touchstart",
    (e) => {
      const t = e.changedTouches[0];
      if (lookId !== null) return;
      lookId = t.identifier;
      lastX = t.clientX;
      lastY = t.clientY;
      e.preventDefault(); // also stops the synthetic mouse events
    },
    { passive: false },
  );
  canvas.addEventListener(
    "touchmove",
    (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== lookId) continue;
        player.look((t.clientX - lastX) * 1.5, (t.clientY - lastY) * 1.5);
        lastX = t.clientX;
        lastY = t.clientY;
      }
      e.preventDefault();
    },
    { passive: false },
  );
  const endLook = (e) => {
    for (const t of e.changedTouches) if (t.identifier === lookId) lookId = null;
  };
  canvas.addEventListener("touchend", endLook);
  canvas.addEventListener("touchcancel", endLook);

  // ---- driving controls: steer buttons left, pedals right
  const driveEl = root.querySelector("#touch-drive");
  const driveKeys = { left: "KeyA", right: "KeyD", gas: "KeyW", brake: "KeyS" };
  for (const btn of root.querySelectorAll("[data-drive]")) {
    const code = driveKeys[btn.dataset.drive];
    // Track this button's own touches by identifier: a plain touchend
    // handler fires for ANY finger lifting over the element, so holding
    // GAS while tapping steer (or vice versa) cancelled the pedal and
    // touches seemed to not register.
    const active = new Set();
    const sync = () => {
      btn.classList.toggle("active", active.size > 0);
      if (active.size) keys.add(code); else keys.delete(code);
    };
    btn.addEventListener("touchstart", (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) active.add(t.identifier);
      sync();
    }, { passive: false });
    const end = (e) => {
      for (const t of e.changedTouches) active.delete(t.identifier);
      sync();
    };
    btn.addEventListener("touchend", end);
    btn.addEventListener("touchcancel", end);
    btn.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") return;
      active.add("pointer");
      sync();
    });
    btn.addEventListener("pointerup", () => { active.delete("pointer"); sync(); });
    btn.addEventListener("pointercancel", () => { active.delete("pointer"); sync(); });
  }
  const setDriveMode = (on) => {
    document.body.classList.toggle("driving", on);
    driveEl?.classList.toggle("hidden", !on);
    if (!on) for (const c of Object.values(driveKeys)) keys.delete(c);
  };

  return { root, setDriveMode };
}
