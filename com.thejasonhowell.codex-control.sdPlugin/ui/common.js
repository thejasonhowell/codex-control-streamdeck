let websocket;
let context;
let action;
let settings = {};

function control(name) {
  return document.querySelector(`[data-setting="${name}"]`);
}

function readSettings() {
  const next = {};
  document.querySelectorAll("[data-setting]").forEach((element) => {
    if (element.type === "checkbox") {
      next[element.dataset.setting] = element.checked;
    } else {
      next[element.dataset.setting] = element.value;
    }
  });
  return next;
}

function applySettings(next) {
  settings = { ...settings, ...next };
  document.querySelectorAll("[data-setting]").forEach((element) => {
    const value = settings[element.dataset.setting];
    if (element.type === "checkbox") {
      element.checked = value !== false;
    } else if (value !== undefined && value !== null) {
      element.value = value;
    }
  });
}

function saveSettings() {
  settings = { ...settings, ...readSettings() };
  websocket?.send(JSON.stringify({
    event: "setSettings",
    context,
    payload: settings,
  }));
}

function sendPluginMessage(payload) {
  websocket?.send(JSON.stringify({
    action,
    context,
    event: "sendToPlugin",
    payload,
  }));
}

window.connectElgatoStreamDeckSocket = (port, uuid, event, info, actionInfo) => {
  action = JSON.parse(actionInfo).action;
  context = JSON.parse(actionInfo).context;
  applySettings(JSON.parse(actionInfo).payload?.settings ?? {});

  websocket = new WebSocket(`ws://127.0.0.1:${port}`);
  websocket.onopen = () => {
    websocket.send(JSON.stringify({ event, uuid }));
    document.querySelectorAll("[data-setting]").forEach((element) => {
      element.addEventListener("input", saveSettings);
      element.addEventListener("change", saveSettings);
    });
  };
  websocket.onmessage = (message) => {
    const eventPayload = JSON.parse(message.data);
    if (eventPayload.event === "didReceiveSettings") {
      applySettings(eventPayload.payload.settings ?? {});
    }
    if (eventPayload.event === "sendToPropertyInspector") {
      window.dispatchEvent(new CustomEvent("streamdeck-message", {
        detail: eventPayload.payload,
      }));
    }
  };
};
