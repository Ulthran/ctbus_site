// CloudFront viewer-request function: serve the SPA shell for known client-side routes only.
// Anything else without a file extension falls through to S3, which has no such key, so
// CloudFront answers with a real 404 (/404.html) instead of a soft-404 (HTTP 200).
// Keep SPA_ROUTES in sync with the first path segment of every route in src/src/main.js
// (test/spa-redirect.test.js fails if they drift).
// eslint-disable-next-line @shopify/prefer-module-scope-constants -- CloudFront Functions need var
var SPA_ROUTES = [
  "about",
  "blog",
  "certifications",
  "education",
  "favorite-number",
  "jupyter",
  "music",
  "past-work",
  "pcmp",
  "privacy",
  "projects",
  "resume",
  "session",
  "sports",
  "terms-of-service",
  "whoop",
];

// Paths that have their own prerendered HTML file (dist/prerendered.json). Terraform swaps the empty
// placeholder list below for the real one at deploy time. Anything else, such as an unpublished post on dev,
// falls back to the SPA shell.
// eslint-disable-next-line @shopify/prefer-module-scope-constants -- CloudFront Functions need var
var PRERENDERED = JSON.parse("[]");

// eslint-disable-next-line no-unused-vars
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri.includes(".")) {
    return request; // a static file
  }
  var clean = uri.length > 1 && uri.endsWith("/") ? uri.slice(0, -1) : uri;
  if (PRERENDERED.indexOf(clean) !== -1) {
    request.uri = clean + "/index.html";
    return request;
  }
  var segment = uri.split("/")[1];
  if (SPA_ROUTES.indexOf(segment) !== -1) {
    request.uri = "/index.html";
  }
  return request;
}
