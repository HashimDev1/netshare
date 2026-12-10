import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const landingPath = path.resolve(here, "../pages/LandingPage.jsx");
const modalPath = path.resolve(here, "../components/common/AndroidDownloadModal.jsx");
const regPath = path.resolve(here, "../pages/auth/Register.jsx");
const nodeDashPath = path.resolve(here, "../pages/node/NodeDashboard.jsx");

test("Download Android App CTA is present in Landing Hero, Register, and Node Dashboard with active download link", () => {
  const landing = fs.readFileSync(landingPath, "utf8");
  const modal = fs.readFileSync(modalPath, "utf8");
  const register = fs.readFileSync(regPath, "utf8");
  const nodeDash = fs.readFileSync(nodeDashPath, "utf8");
  const distPath = path.resolve(here, "./androidDistribution.js");
  const dist = fs.readFileSync(distPath, "utf8");

  assert.match(landing, /Become a Node/);
  assert.match(landing, /Download Android App/);
  assert.match(landing, /<AndroidDownloadModal/);

  assert.match(register, /Download NetShare Android App/);
  assert.match(register, /<AndroidDownloadModal/);

  assert.match(nodeDash, /Download Android App/);
  assert.match(nodeDash, /<AndroidDownloadModal/);

  assert.match(modal, /Download \{fileName\}/);
  assert.match(dist, /https:\/\/github\.com\/netshare-repo\/netshare-android\/releases\/download\/v1\.0\.0\/NetShare\.apk/);
});
