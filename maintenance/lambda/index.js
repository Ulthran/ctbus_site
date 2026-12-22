// Standby "maintenance" page, kept for the next time DNS needs to be pointed at a holding page.
// 503 + Retry-After tells browsers and crawlers the outage is temporary.
exports.handler = async function () {
  const body = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Maintenance</title>
  </head>
  <body>
    <h1 style="text-align: center; padding: 20px;">Maintenance in progress</h1>
    <p style="text-align: center;">I'm playing around with the domain configuration. Please check back later!</p>
  </body>
</html>
`;
  return {
    statusCode: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": "3600",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    },
    body,
  };
};
