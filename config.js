// Agent Daily Meeting — frontend configuration.
// Set API_URL to the deployed Apps Script Web App URL (ends in /exec)
// before publishing. Empty API_URL = local demo mode (data stays in
// that browser only; never use demo mode for the real meeting).
var MEETING_CONFIG = {
  API_URL: 'https://script.google.com/macros/s/AKfycbx2w3895xqU5LqF99ok3A3Qx3AQHSTpd1knX1vFFciUzYua0wTgfgS6zs34dfVt0D7Zkg/exec',
  TIMEZONE: 'Europe/Paris',
  MEETING_TIME: '22:00'
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = MEETING_CONFIG;
}
