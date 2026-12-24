"use strict";
const $ = (id) => document.getElementById(id);
const shapes = {
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14m10-14v14M3 10h4m-4 4h4m10-4h4m-4 4h4"/>',
  save: '<path d="M6 5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v15l-6-4-6 4z"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
  prev: '<path d="m14 6-6 6 6 6"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};
const icon = (key) =>
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' +
  shapes[key] +
  "</svg>";
const safe = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

const state = JSON.parse($("initial-state").textContent);
const byId = new Map();
const detailsLoaded = new Set();
const curated = films.map((f) => ({
  ...f,
  poster: "/" + f.poster,
  backdrop: f.backdrop ? "/" + f.backdrop : "",
}));
for (const film of curated) {
  byId.set(film.id, film);
  detailsLoaded.add(film.id);
}
let spotlight = [335984, 120467, 157336].map((id) => byId.get(id));
const emptyFilm = {
  year: "",
  genres: [],
  score: null,
  cast: [],
  director: "",
  runtime: "",
  synopsis: "",
  poster: "",
};
function registerSaved(entries) {
  for (const entry of entries) {
    if (!byId.has(entry.id)) byId.set(entry.id, { ...emptyFilm, ...entry });
  }
}
let library = state.library;
let watchlist = state.watchlist || [];
let listsStatus = state.staticDiscover ? "loading" : "ready";
registerSaved(library);
registerSaved(watchlist);
registerSaved(state.entries || []);
let slide = 0,
  genre = "All films",
  limit = 5,
  sort = state.sort || "recent",
  timer,
  selected = null,
  opener = null;
let collection = "curated",
  remote = [],
  currentPage = 0,
  lastPage = 0,
  lookup,
  searchTimer,
  loading = false,
  catalogError = "";
const busy = new Set();
function notify(message) {
  $("toast").textContent = message;
  clearTimeout(timer);
  timer = setTimeout(() => {
    $("toast").textContent = "";
  }, 2400);
}
function saved(id) {
  return library.find((entry) => entry.id === id);
}
const titleParts = {
  335984: ["Blade Runner", "2049"],
  120467: ["The Grand", "Budapest Hotel"],
  157336: ["Interstellar", ""],
};
function drawFeature() {
  const f = spotlight[slide];
  const [first, last] = titleParts[f.id] || [f.title, ""];
  if ($("still").src !== f.backdrop) $("still").src = f.backdrop;
  $("still").alt = "";
  $("feature-title").innerHTML =
    safe(first) + (last ? " <em>" + safe(last) + "</em>" : "");
  $("feature-meta").innerHTML = [
    f.year,
    f.runtime,
    f.genres.slice(0, 2).join(" / "),
  ]
    .filter(Boolean)
    .map(safe)
    .join('<b aria-hidden="true"></b>');
  $("feature-summary").textContent = f.synopsis;
  $("feature-save").innerHTML =
    icon(saved(f.id) ? "check" : "plus") +
    (saved(f.id) ? "In my list" : "My list");
  $("feature-save").setAttribute("aria-pressed", String(!!saved(f.id)));
  $("feature-watch").innerHTML = watchButton(f, "button glass");
  $("slide-index").innerHTML =
    String(slide + 1).padStart(2, "0") + " <em>/ " + String(spotlight.length).padStart(2, "0") + "</em>";
}

function requireAccount(id) {
  if (state.userId) return true;
  location.href = "/login?film=" + encodeURIComponent(id);
  return false;
}
async function hasAccount(id) {
  if (!(await sessionReady)) {
    notify("Could not load your account. Reload the page to try again.");
    return false;
  }
  return requireAccount(id);
}
function filmParams(f) {
  return new URLSearchParams({
    movieId: f.id,
    title: f.title,
    imgURL: f.poster || "",
    year: f.year || "",
    genres: f.genres.join("|"),
  });
}
function watchButton(f, classes, compact = false) {
  if (saved(f.id)) return "";
  const queued = watchlist.some((entry) => entry.id === f.id);
  const action = queued ? "Remove " + f.title + " from watchlist" : "Add " + f.title + " to watchlist";
  return '<button class="' + classes + (queued ? " queued" : "") + '" data-watch="' + f.id +
    '" title="' + safe(action) + '" aria-label="' + safe(action) + '" aria-pressed="' + queued + '">' +
    icon("save") + (compact ? "" : queued ? "On watchlist" : "Watchlist") + "</button>";
}
async function changeWatchlist(id) {
  if (!(await hasAccount(id)) || busy.has(id)) return;
  const f = byId.get(id);
  const queued = watchlist.some((entry) => entry.id === id);
  busy.add(id);
  try {
    const response = await fetch("/api/watchlist/" + id, {
      method: queued ? "DELETE" : "PUT",
      body: queued ? undefined : filmParams(f),
    });
    if (response.status === 401) {
      location.href = "/login?film=" + id;
      return;
    }
    if (response.status === 409) {
      await loadSession();
      notify("This film is already in your rated list.");
      return;
    }
    if (!response.ok) throw new Error("Watchlist update failed");
    if (queued) watchlist = watchlist.filter((entry) => entry.id !== id);
    else watchlist.push({ id });
    render();
    if (selected === id && $("detail").open) drawDetail(id);
    notify(queued ? "Removed from watchlist" : "Added to watchlist");
  } catch {
    notify("Could not update your watchlist. Please try again.");
  } finally {
    busy.delete(id);
  }
}
async function changeLibrary(id, rating, remove = false) {
  if (!(await hasAccount(id)) || busy.has(id)) return;
  const wasSaved = Boolean(saved(id));
  const f = byId.get(id);
  busy.add(id);
  try {
    const body = filmParams(f);
    body.set("score", rating ?? "");
    const response = await fetch(remove ? "/remove" : "/save-movie-score", {
      method: "POST",
      headers: { Accept: "application/json" },
      body,
    });
    if (response.status === 401) {
      location.href = "/login?film=" + id;
      return;
    }
    if (!response.ok) throw new Error("Save failed");
    if (remove) library = library.filter((item) => item.id !== id);
    else if (saved(id)) saved(id).rating = rating;
    else library.push({ id, rating });
    if (!remove) watchlist = watchlist.filter((entry) => entry.id !== id);
    notify(
      remove
        ? "Removed from my list"
        : wasSaved
          ? "Rating saved"
          : "Added to my list",
    );
  } catch {
    notify("Could not save the change. Please try again.");
  } finally {
    busy.delete(id);
    render();
    if (selected === id && $("detail").open) drawDetail(id);
  }
}
async function toggle(id) {
  if (!(await hasAccount(id)) || busy.has(id)) return;
  const entry = saved(id);
  const title = byId.get(id).title;
  const dialog = $(entry ? "confirm-remove" : "rate-film");
  if (dialog.open) return;
  if (entry) {
    $("remove-message").textContent = entry.rating
      ? `Removing “${title}” will also delete your ${entry.rating}/10 rating.`
      : `“${title}” will be removed from your list.`;
  } else {
    $("rate-message").textContent = title;
    dialog.querySelector('[value="save"]').textContent = watchlist.some((item) => item.id === id)
      ? "Move to my list" : "Save to my list";
    dialog.querySelector("form").reset();
  }
  dialog.returnValue = "";
  const closed = new Promise((resolve) =>
    dialog.addEventListener("close", resolve, { once: true }),
  );
  dialog.showModal();
  await closed;
  if (entry && dialog.returnValue === "remove") return changeLibrary(id, null, true);
  if (!entry && dialog.returnValue === "save") {
    return changeLibrary(id, Number(dialog.querySelector("form").elements.score.value));
  }
}
$("cancel-rating").onclick = () => $("rate-film").close();
function poster(f) {
  return f.poster
    ? '<img loading="lazy" width="400" height="600" src="' +
        safe(f.poster) +
        '" alt="">'
    : '<span class="no-poster">' + safe(f.title) + "</span>";
}
function card(f, entry, isShared) {
  const isSaved = !!saved(f.id);
  return (
    '<article class="card"><div class="poster"><a href="/moviepage?movie_id=' +
    f.id +
    '" data-film="' +
    f.id +
    '" aria-label="View ' +
    safe(f.title) +
    '">' +
    poster(f) +
    "</a>" +
    '<button class="bookmark ' +
    (isSaved ? "saved" : "") +
    '" title="' + (isSaved ? "Remove from my list" : "Rate and add to my list") + '" data-save="' +
    f.id +
    '" aria-label="' +
    (isSaved ? "Remove " : "Save ") +
    safe(f.title) +
    (isSaved ? " from" : " to") +
    ' my list" aria-pressed="' +
    isSaved +
    '">' +
    icon(isSaved ? "check" : "plus") +
    "</button>" + watchButton(f, "bookmark watch-toggle", true) + "</div>" +
    '<h3><a href="/moviepage?movie_id=' +
    f.id +
    '" data-film="' +
    f.id +
    '">' +
    safe(f.title) +
    '</a></h3><div class="card-meta"><span>' +
    [f.year, f.genres[0]].filter(Boolean).map(safe).join(" · ") +
    '</span><span class="score" title="' +
    (entry
      ? isShared
        ? "Shared list rating"
        : "Your rating"
      : "TMDB community score") +
    '"><span class="star" aria-hidden="true">★</span> ' +
    (entry
      ? (entry.rating ? entry.rating + "/10" : "Unrated")
      : f.score
        ? f.score.toFixed(1)
        : "—") +
    "</span></div></article>"
  );
}

function deduplicate(items) {
  return [...new Map(items.map((f) => [f.id, f])).values()];
}
function loadCatalog(page = 1) {
  clearTimeout(searchTimer);
  lookup?.abort();
  const request = new AbortController();
  lookup = request;
  const q = $("query").value.trim();
  if (page === 1) {
    remote = [];
    lastPage = 0;
    currentPage = 0;
  }
  catalogError = "";
  loading = true;
  render();
  searchTimer = setTimeout(
    async () => {
      try {
        const response = await fetch(
          "/api/catalog?" + new URLSearchParams({ q, page }),
          { signal: request.signal },
        );
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (request !== lookup) return;
        data.films.forEach((f) => {
          if (!detailsLoaded.has(f.id)) byId.set(f.id, f);
        });
        remote = deduplicate([
          ...remote,
          ...data.films.map((f) => byId.get(f.id)),
        ]);
        currentPage = page;
        lastPage = data.pages;
      } catch {
        if (!request.signal.aborted)
          catalogError = "Live movie data could not be loaded.";
      } finally {
        if (request === lookup) {
          loading = false;
          render();
        }
      }
    },
    q && page === 1 ? 220 : 0,
  );
}
function updateCatalog() {
  if (
    state.page === "discover" &&
    ($("query").value.trim() || collection === "now")
  )
    return loadCatalog();
  clearTimeout(searchTimer);
  lookup?.abort();
  lookup = null;
  remote = [];
  loading = false;
  catalogError = "";
  render();
}
function render() {
  const page = state.page,
    query = $("query").value.trim().toLowerCase(),
    isList = page !== "discover",
    searching = Boolean(query);
  const isCurated = !isList && !searching && collection === "curated";
  $("feature").hidden = isList || searching;
  const activeNav = { list: "nav-list", watchlist: "nav-watchlist", discover: "nav-discover" }[page];
  for (const el of document.querySelectorAll("nav a")) {
    if (el.id === activeNav) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  }
  $("list-count").textContent = library.length;
  const activeList = page === "shared" ? state.entries : page === "watchlist" ? watchlist : library;
  let pool;
  if (isList) {
    pool = activeList.map((entry) => byId.get(entry.id));
    if (searching)
      pool = pool.filter((f) => f.title.toLowerCase().includes(query));
  } else if (searching) {
    const matches = curated.filter((f) =>
      [f.title, f.director, ...f.cast].some((v) =>
        v.toLowerCase().includes(query),
      ),
    );
    pool = deduplicate([...remote, ...matches]);
  } else if (isCurated) {
    const savedIds = new Set([...library, ...watchlist].map((entry) => entry.id));
    pool = listsStatus === "ready" ? curated.filter((film) => !savedIds.has(film.id)) : [];
  } else pool = remote;
  const options = [
    "All films",
    ...[
      "Sci-Fi",
      "Drama",
      "Comedy",
      "Thriller",
      "Animation",
      "Romance",
      "Horror",
    ].filter((g) => pool.some((f) => f.genres.includes(g))),
  ];
  if (!options.includes(genre)) genre = "All films";
  $("genres").innerHTML = options
    .map(
      (g) =>
        '<button class="chip" data-genre="' +
        safe(g) +
        '" aria-pressed="' +
        (g === genre) +
        '">' +
        safe(g) +
        "</button>",
    )
    .join("");
  let items = pool.filter(
    (f) => genre === "All films" || f.genres.includes(genre),
  );
  if (isList && sort.startsWith("title"))
    items.sort(
      (a, b) => a.title.localeCompare(b.title) * (sort === "title" ? 1 : -1),
    );
  if (isList && sort.startsWith("rating")) {
    const ratings = new Map(activeList.map((x) => [x.id, x.rating || 0]));
    items.sort(
      (a, b) =>
        (ratings.get(b.id) - ratings.get(a.id)) * (sort === "rating" ? 1 : -1),
    );
  }
  const title = searching
    ? "Search results"
    : page === "watchlist"
      ? "Watchlist"
    : page === "list"
      ? "My list"
      : page === "shared"
        ? "Shared list"
        : collection === "now"
          ? "Now playing"
          : "The film shelf";
  document.title = (isList || searching ? title : "Discover") + " · MyCineList";
  $("shelf-title").innerHTML = title + "<span>.</span>";
  $("section-kicker").innerHTML =
    "<i></i>" +
    (isList
      ? "Film collection"
      : searching
        ? "Discovery"
        : "Curated discovery");
  $("shelf-tools").innerHTML = isList
    ? '<div class="list-tools"><select class="sort" id="sort" aria-label="Sort list"><option value="recent">List order</option><option value="title">Title A–Z</option><option value="title-desc">Title Z–A</option>' +
      (page === "watchlist" ? "" : '<option value="rating">Highest rated</option><option value="rating-asc">Lowest rated</option>') + '</select>' +
      (page === "list" && library.length
        ? '<button id="share" class="button">Share list</button>'
        : "") +
      "</div>"
    : !searching
      ? '<div class="shelf-switch"><button data-collection="curated" aria-pressed="' +
        (collection === "curated") +
        '">Curated</button><button data-collection="now" aria-pressed="' +
        (collection === "now") +
        '">Now playing</button></div>'
      : "";
  if ($("sort")) $("sort").value = sort;
  const shown =
    isList || searching || collection === "now" ? items : items.slice(0, limit);
  $("result-count").textContent = isCurated && listsStatus !== "ready" ? "" :
    items.length + " film" + (items.length === 1 ? "" : "s");
  $("grid").innerHTML = shown
    .map((f) =>
      card(
        f,
        isList && page !== "watchlist" ? activeList.find((x) => x.id === f.id) : null,
        page === "shared",
      ),
    )
    .join("");
  const remoteMode = !isList && (searching || collection === "now");
  $("more").hidden = remoteMode
    ? currentPage >= lastPage || loading
    : shown.length >= items.length;
  $("catalog-status").textContent = loading ? "Loading films…" : catalogError;
  $("retry").hidden = !catalogError;
  $("empty").hidden = items.length > 0 || loading || Boolean(catalogError);
  if (isCurated && listsStatus === "loading") {
    $("catalog-status").textContent = "Loading your film shelf…";
    $("empty").hidden = true;
  }
  $("empty").innerHTML = searching
    ? '<strong>No matching films</strong><p>Try another title, director, or cast member.</p><button class="text-link" id="clear">Clear search</button>'
    : isCurated && listsStatus === "error"
      ? '<strong>Could not load your film lists.</strong><p><a class="text-link" href="/">Reload the shelf</a></p>'
    : isCurated
      ? '<strong>You’ve saved every curated pick.</strong><p>Explore Now playing to find more films.</p>'
    : page === "watchlist" && !watchlist.length
      ? '<strong>Your watchlist is empty.</strong><p>Use the bookmark on a film you want to watch.</p><a class="text-link" href="/">Discover films</a>'
    : page === "list" && !library.length
      ? '<strong>Your list is ready for its first film.</strong><p>Use the plus on a film to add your rating.</p><a href="/" class="text-link">Discover films</a>'
      : "<strong>No films to show.</strong>";
  if (!$("feature").hidden) drawFeature();
}
function drawDetail(id, focus) {
  const f = byId.get(id),
    entry = saved(id);
  selected = id;
  $("detail-content").innerHTML =
    '<button class="close" aria-label="Close film details" data-close>' +
    icon("close") +
    '</button><div class="detail-body"><img src="' +
    safe(f.poster) +
    '" alt="' +
    safe(f.title) +
    ' poster" ' +
    (f.poster ? "" : "hidden") +
    '><div><div class="kicker"><i></i> Film details</div><h2 id="detail-title">' +
    safe(f.title) +
    "</h2>" +
    '<div class="metadata">' +
    [f.year, f.runtime, f.genres.join(" / ")]
      .filter(Boolean)
      .map(safe)
      .join(" · ") +
    "</div><p>" +
    safe(f.synopsis) +
    '</p><div class="credits"><b>Directed by</b> ' +
    safe(f.director || "Unavailable") +
    '</div><div class="credits"><b>Starring</b> ' +
    safe(f.cast.join(", ") || "Unavailable") +
    '</div><div class="credits"><b>TMDB score</b> ' +
    (f.score ? f.score.toFixed(1) : "—") +
    " / 10</div>" +
    (entry ? '<label class="rate">Your rating <select id="rating" class="sort"><option value="" disabled>Choose a rating</option>' +
    Array.from(
      { length: 10 },
      (_, i) => '<option value="' + (i + 1) + '">' + (i + 1) + " / 10</option>",
    ).join("") +
    '</select></label>' : "") +
    '<div class="actions"><button id="detail-save" class="button red">' +
    icon(entry ? "check" : "plus") +
    (entry ? "Remove from list" : "Add to my list") +
    "</button>" +
    watchButton(f, "button outline") +
    (f.trailer
      ? '<a class="button outline" target="_blank" rel="noreferrer" href="https://www.youtube.com/watch?v=' +
        encodeURIComponent(f.trailer) +
        '">Watch trailer</a>'
      : "") +
    "</div></div></div>";
  if (entry) $("rating").value = entry.rating || "";
  if (focus) $(focus)?.focus();
}

let detailRequest;
async function openDetail(id) {
  opener = document.activeElement;
  selected = id;
  detailRequest?.abort();
  if (!$("detail").open) $("detail").showModal();
  if (detailsLoaded.has(id)) {
    drawDetail(id);
    $("detail").querySelector("[data-close]").focus();
    return;
  }
  $("detail-content").innerHTML =
    '<div class="share-box"><button class="close" data-close aria-label="Close film details">' +
    icon("close") +
    '</button><h2 id="detail-title">Film details</h2><p role="status">Loading film…</p></div>';
  const request = new AbortController();
  detailRequest = request;
  try {
    const response = await fetch("/api/films/" + id, {
      signal: request.signal,
    });
    if (!response.ok) throw new Error();
    const f = await response.json();
    byId.set(id, f);
    detailsLoaded.add(id);
    if (selected === id && $("detail").open) {
      drawDetail(id);
      $("detail").querySelector("[data-close]").focus();
    }
  } catch {
    if (request.signal.aborted || selected !== id) return;
    if (byId.has(id)) {
      drawDetail(id);
      notify("Some movie details are unavailable.");
    } else
      $("detail-content").querySelector("[role=status]").textContent =
        "This film could not be loaded. Close and try again.";
  }
}
function share() {
  const url = new URL("/list/" + state.userId, location.origin);
  opener = document.activeElement;
  selected = null;
  $("detail-content").innerHTML =
    '<div class="share-box"><button class="close" data-close aria-label="Close">' +
    icon("close") +
    '</button><h2 id="detail-title">Share my list</h2><p>Anyone with this link can see the films and ratings in your list.</p><label>List link<input readonly id="share-url"></label><p><button id="copy" class="button red">Copy link</button></p><span id="copy-status" role="status"></span></div>';
  $("share-url").value = url.href;
  $("detail").showModal();
}
document.querySelectorAll("[data-icon]").forEach((el) => {
  el.innerHTML = icon(el.dataset.icon);
});
$("feature-open").onclick = () => openDetail(spotlight[slide].id);
$("feature-save").onclick = () => toggle(spotlight[slide].id);
function changeSlide(n) {
  slide = (slide + n + spotlight.length) % spotlight.length;
  drawFeature();
}
let rotation;
function setRotation(enabled) {
  clearInterval(rotation);
  rotation = null;
  $("rotate").textContent = enabled ? "Ⅱ" : "▶";
  $("rotate").setAttribute("aria-label", enabled ? "Pause carousel" : "Play carousel");
  if (enabled) rotation = setInterval(() => {
    if (document.hidden || $("feature").hidden || document.querySelector("dialog[open]")) return;
    if ($("feature").querySelector("button:not(#rotate):hover") ||
        ($("feature").contains(document.activeElement) && document.activeElement !== $("rotate"))) return;
    changeSlide(1);
  }, 8000);
}
$("rotate").onclick = () => setRotation(!rotation);
function stepFeature(direction) {
  setRotation(false);
  changeSlide(direction);
}
$("prev").onclick = () => stepFeature(-1);
$("next").onclick = () => stepFeature(1);

async function loadSpotlight() {
  try {
    const response = await fetch("/api/catalog?q=&page=1");
    if (!response.ok) return;
    const data = await response.json();
    const picks = deduplicate(data.films)
      .filter((film) => film.title && film.backdrop)
      .slice(0, 5);
    if (!picks.length) return;
    const results = await Promise.allSettled(picks.map(async (film) => {
      const image = new Image();
      image.src = film.backdrop;
      await image.decode();
      return film;
    }));
    const ready = results.filter((result) => result.status === "fulfilled").map((result) => result.value);
    if (!ready.length) return;
    for (const film of ready) {
      if (!detailsLoaded.has(film.id)) byId.set(film.id, film);
    }
    spotlight = ready;
    slide = 0;
    $("feature-label").textContent = "Now playing";
    $("prev").hidden = $("next").hidden = $("rotate").hidden = ready.length === 1;
    drawFeature();
    setRotation(ready.length > 1 && !matchMedia("(prefers-reduced-motion: reduce)").matches);
  } catch {
    // Keep the bundled spotlight available when the feed or artwork is offline.
  }
}

$("more").onclick = () => {
  if ($("query").value.trim() || collection === "now") {
    loadCatalog(currentPage + 1);
    return;
  }
  const last = $("grid").children.length;
  limit += 5;
  render();
  $("grid").children[last]?.querySelector("a")?.focus();
};
$("retry").onclick = () => loadCatalog(currentPage + 1);
$("query").oninput = () => {
  genre = "All films";
  limit = 5;
  updateCatalog();
};
$("query").closest("form").onsubmit = (e) => {
  e.preventDefault();
  updateCatalog();
};
document.addEventListener("click", async (event) => {
  const t = event.target.closest("button,a");
  if (!t) return;
  if (t.dataset.collection) {
    collection = t.dataset.collection;
    genre = "All films";
    limit = 5;
    updateCatalog();
    return;
  }
  if (t.dataset.genre) {
    genre = t.dataset.genre;
    limit = 5;
    render();
    [...$("genres").children].find((el) => el.dataset.genre === genre)?.focus();
  } else if (t.dataset.film) {
    event.preventDefault();
    openDetail(Number(t.dataset.film));
  } else if (t.dataset.watch) {
    const id = Number(t.dataset.watch);
    const region = t.closest("#detail, #feature, #grid");
    await changeWatchlist(id);
    const next = region?.querySelector('[data-watch="' + id + '"]') || region?.querySelector("[data-film]") || $("query");
    next.focus({ preventScroll: true });
  } else if (t.dataset.save) {
    const id = Number(t.dataset.save);
    await toggle(id);
    const next = document.querySelector('[data-save="' + id + '"]') ||
      $("grid").querySelector("[data-film]") || $("empty").querySelector("a");
    next?.focus({ preventScroll: true });
  } else if (t.id === "detail-save") toggle(selected);
  else if (t.hasAttribute("data-close")) $("detail").close();
  else if (t.id === "share") share();
  else if (t.id === "copy") {
    try {
      await navigator.clipboard.writeText($("share-url").value);
      $("copy-status").textContent = "Link copied.";
    } catch {
      $("share-url").select();
      $("copy-status").textContent = "Select and copy the link above.";
    }
  } else if (t.id === "clear") {
    $("query").value = "";
    updateCatalog();
    $("query").focus();
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "rating") changeLibrary(selected, Number(e.target.value));
  if (e.target.id === "sort") {
    sort = e.target.value;
    render();
    $("sort").focus();
  }
});
document.addEventListener("keydown", (e) => {
  if (
    e.key === "/" &&
    !document.querySelector("dialog[open]") &&
    !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
  ) {
    e.preventDefault();
    $("query").focus();
  }
});
$("detail").addEventListener("click", (e) => {
  if (e.target === $("detail")) $("detail").close();
});

$("detail").addEventListener("close", () => {
  detailRequest?.abort();
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  else if (selected)
    document
      .querySelector('[data-film="' + selected + '"]')
      ?.focus({ preventScroll: true });
  selected = null;
});
async function loadSession() {
  try {
    const response = await fetch("/api/session", { cache: "no-store" });
    if (!response.ok) throw new Error("Session unavailable");
    const account = await response.json();
    state.userId = account.userId;
    library = account.library;
    watchlist = account.watchlist || [];
    listsStatus = "ready";
    registerSaved(library);
    registerSaved(watchlist);
    const link = document.querySelector(".account-link");
    link.href = account.userId ? "/logout" : "/login";
    link.textContent = account.userId ? "Sign out" : "Sign in";
    $("nav-discover").href = account.userId ? "/loggedin" : "/";
    render();
    if (selected && $("detail").open && detailsLoaded.has(selected)) drawDetail(selected);
    return true;
  } catch {
    listsStatus = "error";
    render();
    return false;
  }
}
let sessionReady = state.staticDiscover ? loadSession() : Promise.resolve(true);
window.addEventListener("pageshow", (event) => {
  if (!event.persisted || state.page !== "discover") return;
  listsStatus = "loading";
  render();
  sessionReady = loadSession();
});
$("query").value = state.staticDiscover
  ? (new URLSearchParams(location.search).get("q") || "").slice(0, 200)
  : state.query;
updateCatalog();
if (state.filmId) openDetail(state.filmId);
if (state.page === "discover") loadSpotlight();
