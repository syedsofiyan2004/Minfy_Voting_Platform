/**
 * CloudFront Function (viewer request, cloudfront-js-2.0) for the static-site behavior only.
 * Extension-less paths are client-side routes and are served index.html; files keep their own
 * status codes. Distribution-wide custom error responses are deliberately not used, because they
 * would also rewrite /api/* 403/404 responses into 200 HTML.
 */
export const SPA_ROUTING_FUNCTION_CODE = `function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri !== '/' && uri.lastIndexOf('.') <= uri.lastIndexOf('/')) {
    request.uri = '/index.html';
  }
  return request;
}`;
