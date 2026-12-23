// Notes are stored as one JSON list under the key "notes", via the site's data API (absolute path).
const API = "/api/data/hello-notes/notes";
const list = document.getElementById("list");
let notes = [];

// Only a 404 means "no notes yet". Any other failure must stop us, or the next save would erase the list.
async function load() {
  const r = await fetch(API);
  if (r.status === 401) {
    location.reload();
    throw new Error("signed out");
  }
  if (r.status === 404) notes = [];
  else if (r.ok) notes = await r.json();
  else throw new Error("could not load notes");
  render();
}

async function save() {
  const r = await fetch(API, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(notes),
  });
  if (!r.ok) throw new Error("could not save notes");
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
