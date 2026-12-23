// Notes are stored as one JSON list under the key "notes" (relative URL: the site lives under /<slug>/).
const API = "../api/data/hello-notes/notes";
const list = document.getElementById("list");
let notes = [];

async function load() {
  const r = await fetch(API);
  notes = r.ok ? await r.json() : [];
  render();
}

async function save() {
  await fetch(API, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(notes),
  });
}

function render() {
  list.replaceChildren(
    ...notes.map((n, i) => {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.textContent = n;
      const del = document.createElement("button");
      del.textContent = "x";
      del.onclick = async () => {
        notes.splice(i, 1);
        render();
        await save();
      };
      li.append(span, del);
      return li;
    })
  );
}

document.getElementById("form").onsubmit = async (e) => {
  e.preventDefault();
  await load(); // pick up other people's changes first
  notes.push(document.getElementById("text").value);
  document.getElementById("text").value = "";
  render();
  await save();
};

load();
