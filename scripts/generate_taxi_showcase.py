import os
import subprocess
import time
import shutil

import utils.transport
import utils.session
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
HTML_FILE = os.path.abspath(r"scripts\taxi_showcase.html")
OUTPUT_SHOWCASE = os.path.abspath(r"screenshots\taxi_screens_showcase.png")
OUTPUT_MERGED = os.path.abspath(r"screenshots\UserApk\merged\merge_taxi.png")
TAXI_DIR = os.path.abspath(r"screenshots\UserApk\taxi")
ARTIFACT_DIR = r"C:\Users\admin\.gemini\antigravity\brain\8b3948a9-1f77-42b8-a6c0-a4ae9b1fe8c5"

os.makedirs(TAXI_DIR, exist_ok=True)
os.makedirs(os.path.dirname(OUTPUT_MERGED), exist_ok=True)

# Build the complete HTML
html_content = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>SuperApp Taxi Flow Showcase</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
  body {
    background: #EBF0F7;
    padding: 40px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
  }
  
  .showcase-header {
    text-align: center;
    margin-bottom: 36px;
  }
  .showcase-title {
    font-size: 32px;
    font-weight: 800;
    color: #111827;
    letter-spacing: -0.5px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
  }
  .showcase-badge {
    background: linear-gradient(135deg, #FF7A1A 0%, #FF5100 100%);
    color: #fff;
    font-size: 14px;
    font-weight: 700;
    padding: 6px 16px;
    border-radius: 999px;
    box-shadow: 0 4px 12px rgba(255, 107, 0, 0.3);
  }
  .showcase-subtitle {
    font-size: 16px;
    color: #64748B;
    margin-top: 8px;
    font-weight: 500;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(5, 380px);
    gap: 28px;
    justify-content: center;
  }

  /* Phone Mockup Frame */
  .phone {
    width: 380px;
    height: 800px;
    background: #FFFFFF;
    border-radius: 44px;
    position: relative;
    box-shadow: 0 25px 50px -12px rgba(15, 23, 42, 0.15), 0 0 0 1px rgba(0, 0, 0, 0.06);
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  /* Status Bar */
  .status-bar {
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 24px;
    font-size: 13px;
    font-weight: 700;
    color: #111827;
    z-index: 50;
    flex-shrink: 0;
  }
  .status-bar.dark-text { color: #111827; }
  .status-bar.light-text { color: #FFFFFF; }
  .status-bar-icons {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .status-bar-icons svg {
    width: 15px;
    height: 15px;
    fill: currentColor;
  }

  /* Dynamic Island Notch */
  .notch {
    width: 108px;
    height: 26px;
    background: #000000;
    border-radius: 14px;
    position: absolute;
    top: 9px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 60;
  }

  /* Screen Content */
  .screen-content {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    position: relative;
    background: #F8F9FA;
  }

  /* Home Bar Indicator */
  .home-bar {
    width: 128px;
    height: 4px;
    background: #111827;
    border-radius: 2px;
    position: absolute;
    bottom: 8px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 70;
  }
  .home-bar.light { background: #FFFFFF; }

  /* App Header */
  .app-header {
    padding: 8px 20px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: #FFFFFF;
    border-bottom: 1px solid #F1F5F9;
  }
  .app-header.transparent {
    background: transparent;
    border-bottom: none;
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 40;
  }
  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .user-avatar {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: linear-gradient(135deg, #FF6B00 0%, #FF8A00 100%);
    color: #FFFFFF;
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 700;
    font-size: 15px;
    box-shadow: 0 4px 10px rgba(255, 107, 0, 0.25);
  }
  .brand-title {
    font-size: 17px;
    font-weight: 800;
    color: #111827;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .brand-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #FF6B00;
  }
  .location-sub {
    font-size: 12px;
    color: #64748B;
    font-weight: 500;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .icon-circle {
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: #F1F5F9;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #111827;
    position: relative;
    cursor: pointer;
  }
  .icon-circle.white-glass {
    background: rgba(255, 255, 255, 0.9);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.1);
  }
  .badge-dot {
    width: 8px;
    height: 8px;
    background: #FF6B00;
    border: 2px solid #FFFFFF;
    border-radius: 50%;
    position: absolute;
    top: 6px;
    right: 6px;
  }

  /* SuperApp Buttons */
  .btn-primary {
    background: linear-gradient(135deg, #FF7A1A 0%, #FF5100 100%);
    color: #FFFFFF;
    font-weight: 700;
    font-size: 15px;
    padding: 15px 20px;
    border-radius: 16px;
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    box-shadow: 0 8px 20px rgba(255, 107, 0, 0.32);
    cursor: pointer;
    width: 100%;
    text-align: center;
  }
  .btn-dark {
    background: #111827;
    color: #FFFFFF;
    font-weight: 700;
    font-size: 15px;
    padding: 15px 20px;
    border-radius: 16px;
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    box-shadow: 0 6px 18px rgba(17, 24, 39, 0.2);
    cursor: pointer;
    width: 100%;
    text-align: center;
  }
  .btn-outline {
    background: transparent;
    color: #111827;
    font-weight: 700;
    font-size: 14px;
    padding: 13px 20px;
    border-radius: 16px;
    border: 1.5px solid #E2E8F0;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    width: 100%;
  }

  /* Cards */
  .card {
    background: #FFFFFF;
    border-radius: 20px;
    padding: 16px;
    box-shadow: 0 4px 14px rgba(17, 24, 39, 0.04);
    border: 1px solid #F1F5F9;
  }

  /* Bottom Nav Bar */
  .bottom-nav {
    height: 64px;
    background: #FFFFFF;
    border-top: 1px solid #F1F5F9;
    display: flex;
    align-items: center;
    justify-content: space-around;
    padding: 0 10px 8px;
    flex-shrink: 0;
  }
  .nav-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    color: #94A3B8;
    font-size: 11px;
    font-weight: 600;
  }
  .nav-item.active {
    color: #FF6B00;
  }
  .nav-item.active-pill {
    background: #FFF4EC;
    color: #FF6B00;
    padding: 6px 16px;
    border-radius: 999px;
    flex-direction: row;
    gap: 6px;
    font-weight: 700;
  }

  /* Map Mockup Background */
  .map-bg {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: #E8ECEF;
    overflow: hidden;
  }
  .map-road-grid {
    position: absolute;
    width: 100%;
    height: 100%;
  }
  
  /* Badges & Tags */
  .badge-tag {
    font-size: 10px;
    font-weight: 700;
    padding: 3px 8px;
    border-radius: 6px;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }
  .badge-tag.green { background: #ECFDF5; color: #059669; }
  .badge-tag.orange { background: #FFF4EC; color: #FF6B00; }
  .badge-tag.yellow { background: #FEFCE8; color: #854D0E; }
  .badge-tag.red { background: #FEF2F2; color: #DC2626; }

  /* SVG Icons */
  svg.feather {
    width: 18px;
    height: 18px;
    stroke: currentColor;
    stroke-width: 2.2;
    stroke-linecap: round;
    stroke-linejoin: round;
    fill: none;
  }
</style>
</head>
<body>

<div class="showcase-header">
  <div class="showcase-title">
    <span>SuperApp</span>
    <span class="showcase-badge">Official UI/UX Flow • Taxi Module</span>
  </div>
  <div class="showcase-subtitle">Design System: SuperApp Orange Theme (#FF6B00) • Clean Cards • Seamless Booking Flow</div>
</div>

<div class="grid">

  <!-- ==============================================
       SCREEN 1: HOME (TAXI & SERVICES)
       ============================================== -->
  <div class="phone" id="screen-1">
    <div class="notch"></div>
    <div class="status-bar dark-text">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content" style="padding: 10px 18px;">
      <!-- Header -->
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
        <div style="display:flex; align-items:center; gap:10px;">
          <div class="user-avatar">RM</div>
          <div>
            <div style="font-size:15px; font-weight:800; color:#111827;">Appzeto <span style="color:#FF6B00;">SuperApp</span></div>
            <div class="location-sub">
              <svg class="feather" style="width:12px; height:12px; color:#FF6B00;" viewBox="0 0 24 24"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
              Old Palasia, Indore ▾
            </div>
          </div>
        </div>
        <div class="icon-circle">
          <svg class="feather" viewBox="0 0 24 24"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
          <div class="badge-dot"></div>
        </div>
      </div>

      <!-- Hero Ride Banner -->
      <div style="background: linear-gradient(135deg, #FF7A1A 0%, #FF5100 100%); border-radius:22px; padding:18px; color:#fff; position:relative; overflow:hidden; box-shadow:0 10px 24px rgba(255, 107, 0, 0.3); margin-bottom:18px;">
        <div style="position:relative; z-index:2; max-width:62%;">
          <span style="background:rgba(255,255,255,0.22); font-size:10px; font-weight:800; padding:4px 8px; border-radius:6px; letter-spacing:0.5px; text-transform:uppercase;">FAST & RELIABLE</span>
          <div style="font-size:20px; font-weight:800; line-height:1.2; margin:6px 0 4px;">Book Your Ride</div>
          <div style="font-size:12px; opacity:0.9; margin-bottom:12px;">Travel smart, save big on every trip across Indore.</div>
          <div style="display:inline-flex; align-items:center; gap:6px; background:#fff; color:#FF5100; font-size:12px; font-weight:800; padding:8px 16px; border-radius:999px; box-shadow:0 4px 10px rgba(0,0,0,0.1);">
            Ride Now ➔
          </div>
        </div>
        <!-- Yellow Taxi Graphic -->
        <div style="position:absolute; right:-12px; bottom:-4px; width:155px; height:105px;">
          <svg viewBox="0 0 480 300" style="width:100%; height:100%; filter:drop-shadow(0 8px 12px rgba(0,0,0,0.2));">
            <ellipse cx="240" cy="254" rx="192" ry="9" fill="#000" opacity="0.2"/>
            <path d="M36 208 C36 188 48 180 72 176 L126 170 C148 136 184 112 234 110 L292 110 C326 112 350 136 372 164 L420 172 C438 176 448 188 448 208 L448 228 L36 228 Z" fill="#FACC15" stroke="#CA8A04" stroke-width="3"/>
            <path d="M150 168 C168 142 192 124 232 122 L286 122 C314 124 334 142 350 166 Z" fill="#C7D2FE"/>
            <rect x="220" y="90" width="46" height="20" rx="4" fill="#1E293B"/>
            <text x="243" y="104" font-size="11" font-weight="900" fill="#FACC15" text-anchor="middle" font-family="sans-serif">TAXI</text>
            <circle cx="116" cy="230" r="34" fill="#1E293B"/>
            <circle cx="116" cy="230" r="16" fill="#94A3B8"/>
            <circle cx="364" cy="230" r="34" fill="#1E293B"/>
            <circle cx="364" cy="230" r="16" fill="#94A3B8"/>
          </svg>
        </div>
      </div>

      <!-- Services Grid -->
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
        <span style="font-size:15px; font-weight:800; color:#111827;">Our Services</span>
        <span style="font-size:12px; font-weight:700; color:#FF6B00;">See All ➔</span>
      </div>
      <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:10px; margin-bottom:16px;">
        <!-- Food -->
        <div style="background:#fff; border-radius:18px; padding:12px 6px; text-align:center; border:1px solid #F1F5F9; box-shadow:0 3px 8px rgba(0,0,0,0.03);">
          <div style="width:44px; height:44px; border-radius:14px; background:#FEF2F2; margin:0 auto 8px; display:flex; align-items:center; justify-content:center; font-size:22px;">🍔</div>
          <div style="font-size:12px; font-weight:700; color:#111827;">Food</div>
        </div>
        <!-- Taxi (Highlighted Active) -->
        <div style="background:#FFFBEB; border-radius:18px; padding:12px 6px; text-align:center; border:2px solid #FACC15; box-shadow:0 4px 12px rgba(250, 204, 21, 0.2); position:relative;">
          <div style="position:absolute; top:-6px; right:4px; background:#FF6B00; color:#fff; font-size:8px; font-weight:800; padding:2px 5px; border-radius:4px;">POPULAR</div>
          <div style="width:44px; height:44px; border-radius:14px; background:#FEFCE8; margin:0 auto 8px; display:flex; align-items:center; justify-content:center; font-size:22px;">🚕</div>
          <div style="font-size:12px; font-weight:800; color:#854D0E;">Taxi</div>
        </div>
        <!-- Quick Commerce -->
        <div style="background:#fff; border-radius:18px; padding:12px 6px; text-align:center; border:1px solid #F1F5F9; box-shadow:0 3px 8px rgba(0,0,0,0.03);">
          <div style="width:44px; height:44px; border-radius:14px; background:#F0FDF4; margin:0 auto 8px; display:flex; align-items:center; justify-content:center; font-size:22px;">🛒</div>
          <div style="font-size:12px; font-weight:700; color:#111827;">Dailyneeds</div>
        </div>
        <!-- Parcel -->
        <div style="background:#fff; border-radius:18px; padding:12px 6px; text-align:center; border:1px solid #F1F5F9; box-shadow:0 3px 8px rgba(0,0,0,0.03);">
          <div style="width:44px; height:44px; border-radius:14px; background:#F5F3FF; margin:0 auto 8px; display:flex; align-items:center; justify-content:center; font-size:22px;">📦</div>
          <div style="font-size:12px; font-weight:700; color:#111827;">Parcel</div>
        </div>
      </div>

      <!-- Quick Where To Box -->
      <div style="background:#FFFFFF; border-radius:18px; padding:14px; border:1.5px solid #E2E8F0; display:flex; align-items:center; gap:12px; margin-bottom:14px; box-shadow:0 4px 12px rgba(0,0,0,0.03);">
        <div style="width:10px; height:10px; border-radius:50%; background:#FF6B00;"></div>
        <div style="flex:1;">
          <div style="font-size:11px; color:#64748B; font-weight:600;">Where to?</div>
          <div style="font-size:13px; font-weight:700; color:#111827;">Search destination in Indore</div>
        </div>
        <div style="background:#F8F9FA; padding:6px 12px; border-radius:10px; font-size:12px; font-weight:700; color:#FF6B00;">Search ➔</div>
      </div>

      <!-- Promo Strip -->
      <div style="background:#FFF4EC; border:1px dashed #FF6B00; border-radius:16px; padding:12px 14px; display:flex; align-items:center; justify-content:space-between;">
        <div style="display:flex; align-items:center; gap:10px;">
          <span style="font-size:20px;">🏷️</span>
          <div>
            <div style="font-size:12px; font-weight:800; color:#FF5100;">Flat ₹50 OFF on first 3 rides</div>
            <div style="font-size:11px; color:#64748B;">Use code: <b style="color:#111827;">SUPERIDE</b></div>
          </div>
        </div>
        <span style="font-size:11px; font-weight:800; color:#FF6B00; background:#fff; padding:5px 10px; border-radius:8px;">APPLY</span>
      </div>
    </div>

    <!-- Bottom Nav -->
    <div class="bottom-nav">
      <div class="nav-item active-pill">
        <svg class="feather" style="width:16px; height:16px;" viewBox="0 0 24 24"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
        <span>Home</span>
      </div>
      <div class="nav-item">
        <svg class="feather" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <span>Orders</span>
      </div>
      <div class="nav-item">
        <svg class="feather" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>
        <span>Wallet</span>
      </div>
      <div class="nav-item">
        <svg class="feather" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
        <span>Profile</span>
      </div>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 2: BOOK A TAXI
       ============================================== -->
  <div class="phone" id="screen-2">
    <div class="notch"></div>
    <div class="status-bar dark-text">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content" style="padding:10px 18px 20px;">
      <!-- Top Bar -->
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
        <div class="icon-circle" style="width:36px; height:36px;">
          <svg class="feather" viewBox="0 0 24 24"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
        </div>
        <div style="font-size:16px; font-weight:800; color:#111827;">Book a Taxi</div>
        <div class="icon-circle" style="width:36px; height:36px;">
          <svg class="feather" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </div>
      </div>

      <!-- Segmented Switcher (Ride Now / Ride Later) -->
      <div style="background:#F1F5F9; border-radius:14px; padding:4px; display:flex; gap:4px; margin-bottom:16px;">
        <div style="flex:1; background:#111827; color:#fff; text-align:center; padding:10px; border-radius:10px; font-size:13px; font-weight:700; display:flex; align-items:center; justify-content:center; gap:6px;">
          <span>🚗</span> Ride Now
        </div>
        <div style="flex:1; color:#64748B; text-align:center; padding:10px; border-radius:10px; font-size:13px; font-weight:600; display:flex; align-items:center; justify-content:center; gap:6px;">
          <span>📅</span> Ride Later
        </div>
      </div>

      <!-- Pickup & Drop Card -->
      <div class="card" style="margin-bottom:18px;">
        <!-- Pickup -->
        <div style="display:flex; align-items:center; gap:12px;">
          <div style="width:12px; height:12px; border-radius:50%; background:#059669; border:2px solid #A7F3D0;"></div>
          <div style="flex:1;">
            <div style="font-size:11px; font-weight:600; color:#64748B;">Pickup Location</div>
            <div style="font-size:14px; font-weight:700; color:#111827;">Chaturvedi Mansion, Palasia</div>
          </div>
          <svg class="feather" style="color:#94A3B8; width:16px;" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"/></svg>
        </div>
        <!-- Route Line -->
        <div style="margin-left:5px; height:22px; border-left:2px dashed #CBD5E1;"></div>
        <!-- Drop -->
        <div style="display:flex; align-items:center; gap:12px;">
          <div style="width:12px; height:12px; border-radius:50%; background:#DC2626; border:2px solid #FECACA;"></div>
          <div style="flex:1;">
            <div style="font-size:11px; font-weight:600; color:#64748B;">Drop Location</div>
            <div style="font-size:14px; font-weight:700; color:#FF6B00;">Select Destination</div>
          </div>
          <div style="width:26px; height:26px; border-radius:50%; background:#F1F5F9; display:flex; align-items:center; justify-content:center; font-weight:700; color:#111827;">+</div>
        </div>
      </div>

      <!-- Saved Places -->
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
        <span style="font-size:15px; font-weight:800; color:#111827;">Saved Places</span>
        <span style="font-size:12px; font-weight:700; color:#FF6B00;">See All ➔</span>
      </div>
      <div style="display:flex; flex-direction:column; gap:10px; margin-bottom:auto;">
        <!-- Home -->
        <div style="background:#fff; border-radius:16px; padding:12px 14px; display:flex; align-items:center; gap:12px; border:1px solid #F1F5F9;">
          <div style="width:38px; height:38px; border-radius:12px; background:#FFF4EC; display:flex; align-items:center; justify-content:center; color:#FF6B00;">
            <svg class="feather" viewBox="0 0 24 24"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
          </div>
          <div style="flex:1;">
            <div style="font-size:14px; font-weight:700; color:#111827;">Home</div>
            <div style="font-size:12px; color:#64748B;">123 Main Street, Old Palasia, Indore</div>
          </div>
        </div>
        <!-- Office -->
        <div style="background:#fff; border-radius:16px; padding:12px 14px; display:flex; align-items:center; gap:12px; border:1px solid #F1F5F9;">
          <div style="width:38px; height:38px; border-radius:12px; background:#EFF6FF; display:flex; align-items:center; justify-content:center; color:#2563EB;">
            <svg class="feather" viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="14" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
          </div>
          <div style="flex:1;">
            <div style="font-size:14px; font-weight:700; color:#111827;">Office</div>
            <div style="font-size:12px; color:#64748B;">456 Business Park, Vijay Nagar</div>
          </div>
        </div>
        <!-- Airport -->
        <div style="background:#fff; border-radius:16px; padding:12px 14px; display:flex; align-items:center; gap:12px; border:1px solid #F1F5F9;">
          <div style="width:38px; height:38px; border-radius:12px; background:#FEFCE8; display:flex; align-items:center; justify-content:center; color:#CA8A04;">
            <svg class="feather" viewBox="0 0 24 24"><path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/></svg>
          </div>
          <div style="flex:1;">
            <div style="font-size:14px; font-weight:700; color:#111827;">Indore Airport (IDR)</div>
            <div style="font-size:12px; color:#64748B;">Departure Terminal 1</div>
          </div>
        </div>
      </div>

      <!-- Action Button -->
      <button class="btn-primary" style="margin-top:14px;">
        Search Available Rides ➔
      </button>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 3: SELECT RIDE (MAP + VEHICLES)
       ============================================== -->
  <div class="phone" id="screen-3">
    <div class="notch"></div>
    <div class="status-bar dark-text">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content">
      <!-- Simulated Vector Map -->
      <div style="height:310px; background:#E5E7EB; position:relative; overflow:hidden;">
        <!-- Roads SVG Pattern -->
        <svg style="width:100%; height:100%;" viewBox="0 0 380 310">
          <rect width="380" height="310" fill="#EBF0F5"/>
          <path d="M-20 60 L400 120" stroke="#CBD5E1" stroke-width="12" fill="none"/>
          <path d="M60 -20 L90 320" stroke="#CBD5E1" stroke-width="14" fill="none"/>
          <path d="M-20 220 L400 160" stroke="#CBD5E1" stroke-width="10" fill="none"/>
          <path d="M260 -20 L300 320" stroke="#CBD5E1" stroke-width="12" fill="none"/>
          <!-- Active Route Line -->
          <path d="M80 80 Q180 90 220 180 T280 230" stroke="#1E293B" stroke-width="6" stroke-linecap="round" fill="none"/>
          <!-- Route Shadow -->
          <path d="M80 80 Q180 90 220 180 T280 230" stroke="#94A3B8" stroke-width="10" stroke-linecap="round" fill="none" opacity="0.3"/>
          <!-- Green Pickup Pin -->
          <circle cx="80" cy="80" r="10" fill="#059669" stroke="#fff" stroke-width="3"/>
          <!-- Red Drop Pin -->
          <circle cx="280" cy="230" r="10" fill="#DC2626" stroke="#fff" stroke-width="3"/>
          <!-- Little Cab on Route -->
          <circle cx="190" cy="140" r="8" fill="#FACC15" stroke="#111827" stroke-width="2"/>
        </svg>

        <!-- Distance / Time Floating Pill -->
        <div style="position:absolute; top:20px; left:50%; transform:translateX(-50%); background:#FFFFFF; border-radius:999px; padding:6px 14px; display:flex; align-items:center; gap:8px; box-shadow:0 6px 16px rgba(0,0,0,0.12); font-size:12px; font-weight:800; color:#111827;">
          <span style="color:#FF6B00;">📍</span> 5.2 km • 15 min
        </div>

        <!-- Back Button -->
        <div class="icon-circle white-glass" style="position:absolute; top:16px; left:16px; width:36px; height:36px;">
          <svg class="feather" viewBox="0 0 24 24"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
        </div>
      </div>

      <!-- Bottom Sheet -->
      <div style="background:#FFFFFF; border-top-left-radius:28px; border-top-right-radius:28px; padding:14px 18px 20px; flex:1; display:flex; flex-direction:column; box-shadow:0 -8px 24px rgba(0,0,0,0.08);">
        <div style="width:36px; height:4px; background:#E2E8F0; border-radius:2px; margin:0 auto 10px;"></div>
        
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
          <span style="font-size:16px; font-weight:800; color:#111827;">Select Ride</span>
          <span style="color:#94A3B8; font-size:18px; font-weight:700;">✕</span>
        </div>

        <!-- Vehicle List -->
        <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:auto;">
          <!-- Economy (Selected) -->
          <div style="background:#FFF8F3; border:2px solid #FF6B00; border-radius:16px; padding:10px 14px; display:flex; align-items:center; gap:12px;">
            <div style="width:48px; height:32px;">
              <svg viewBox="0 0 480 300" style="width:100%; height:100%;"><path d="M52 208 C52 186 62 178 86 174 L118 170 C122 138 140 112 178 110 L262 110 C294 112 316 134 332 162 L394 172 C414 176 424 188 424 208 L424 228 L52 228 Z" fill="#FACC15"/><circle cx="122" cy="230" r="32" fill="#111"/><circle cx="350" cy="230" r="32" fill="#111"/></svg>
            </div>
            <div style="flex:1;">
              <div style="display:flex; align-items:center; gap:6px;">
                <span style="font-size:14px; font-weight:800; color:#111827;">Economy</span>
                <span class="badge-tag green">Best Price</span>
              </div>
              <div style="font-size:11px; color:#64748B;">⏱ 1 min away • 4 seats</div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:16px; font-weight:800; color:#111827;">₹149</div>
              <div style="font-size:10px; color:#64748B;">15 min</div>
            </div>
          </div>

          <!-- Comfort -->
          <div style="background:#F8FAFC; border:1px solid #E2E8F0; border-radius:16px; padding:10px 14px; display:flex; align-items:center; gap:12px;">
            <div style="width:48px; height:32px;">
              <svg viewBox="0 0 480 300" style="width:100%; height:100%;"><path d="M36 208 C36 188 48 180 72 176 L126 170 C148 136 184 112 234 110 L292 110 C326 112 350 136 372 164 L420 172 C438 176 448 188 448 208 L448 228 L36 228 Z" fill="#E2E8F0"/><circle cx="116" cy="230" r="32" fill="#111"/><circle cx="364" cy="230" r="32" fill="#111"/></svg>
            </div>
            <div style="flex:1;">
              <span style="font-size:14px; font-weight:700; color:#111827;">Comfort Sedan</span>
              <div style="font-size:11px; color:#64748B;">⏱ 4 min away • AC Sedan</div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:15px; font-weight:700; color:#111827;">₹179</div>
            </div>
          </div>

          <!-- Premium -->
          <div style="background:#F8FAFC; border:1px solid #E2E8F0; border-radius:16px; padding:10px 14px; display:flex; align-items:center; gap:12px;">
            <div style="width:48px; height:32px;">
              <svg viewBox="0 0 480 300" style="width:100%; height:100%;"><path d="M36 208 C36 188 48 180 72 176 L126 170 C148 136 184 112 234 110 L292 110 C326 112 350 136 372 164 L420 172 C438 176 448 188 448 208 L448 228 L36 228 Z" fill="#1E293B"/><circle cx="116" cy="230" r="32" fill="#111"/><circle cx="364" cy="230" r="32" fill="#111"/></svg>
            </div>
            <div style="flex:1;">
              <span style="font-size:14px; font-weight:700; color:#111827;">Premium</span>
              <div style="font-size:11px; color:#64748B;">⏱ 6 min away • Top Rated</div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:15px; font-weight:700; color:#111827;">₹229</div>
            </div>
          </div>
        </div>

        <div style="display:flex; align-items:center; justify-content:center; gap:6px; margin-bottom:12px; font-size:11px; color:#059669; font-weight:600;">
          <span>✓</span> Best Price Guaranteed • Verified Drivers
        </div>

        <button class="btn-primary">
          Confirm Economy • ₹149
        </button>
      </div>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 4: CONFIRM BOOKING
       ============================================== -->
  <div class="phone" id="screen-4">
    <div class="notch"></div>
    <div class="status-bar dark-text">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content" style="padding:10px 18px 20px;">
      <!-- Top Bar -->
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">
        <div class="icon-circle" style="width:36px; height:36px;">
          <svg class="feather" viewBox="0 0 24 24"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
        </div>
        <div style="font-size:16px; font-weight:800; color:#111827;">Confirm Booking</div>
        <div style="width:36px;"></div>
      </div>

      <!-- Route Card -->
      <div class="card" style="margin-bottom:14px;">
        <div style="display:flex; align-items:center; gap:12px;">
          <div style="width:10px; height:10px; border-radius:50%; background:#059669;"></div>
          <div>
            <div style="font-size:11px; color:#64748B;">Pickup</div>
            <div style="font-size:13px; font-weight:700; color:#111827;">Chaturvedi Mansion, Old Palasia</div>
          </div>
        </div>
        <div style="margin-left:4px; height:18px; border-left:2px dashed #CBD5E1;"></div>
        <div style="display:flex; align-items:center; gap:12px;">
          <div style="width:10px; height:10px; border-radius:50%; background:#DC2626;"></div>
          <div>
            <div style="font-size:11px; color:#64748B;">Destination (5.2 km)</div>
            <div style="font-size:13px; font-weight:700; color:#111827;">56, Vijay Nagar, Indore</div>
          </div>
        </div>
      </div>

      <!-- Selected Vehicle Display -->
      <div class="card" style="text-align:center; padding:18px 14px; margin-bottom:14px; background:linear-gradient(180deg, #FFFFFF 0%, #FFFBF8 100%);">
        <div style="width:140px; height:75px; margin:0 auto 10px;">
          <svg viewBox="0 0 480 300" style="width:100%; height:100%; filter:drop-shadow(0 6px 12px rgba(0,0,0,0.1));">
            <path d="M36 208 C36 188 48 180 72 176 L126 170 C148 136 184 112 234 110 L292 110 C326 112 350 136 372 164 L420 172 C438 176 448 188 448 208 L448 228 L36 228 Z" fill="#FACC15" stroke="#CA8A04" stroke-width="2"/>
            <path d="M150 168 C168 142 192 124 232 122 L286 122 C314 124 334 142 350 166 Z" fill="#C7D2FE"/>
            <circle cx="116" cy="230" r="34" fill="#1E293B"/>
            <circle cx="364" cy="230" r="34" fill="#1E293B"/>
          </svg>
        </div>
        <div style="font-size:17px; font-weight:800; color:#111827;">Economy Cab</div>
        <div style="font-size:12px; color:#64748B; margin-top:2px;">4 Seats • AC • Arrives in 2 mins</div>
      </div>

      <!-- Payment Method -->
      <div class="card" style="margin-bottom:12px; padding:14px;">
        <div style="font-size:11px; font-weight:700; color:#64748B; text-transform:uppercase; margin-bottom:10px;">Payment Method</div>
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="display:flex; align-items:center; gap:10px;">
            <div style="width:34px; height:34px; border-radius:10px; background:#ECFDF5; display:flex; align-items:center; justify-content:center; font-weight:800; color:#059669; font-size:11px;">UPI</div>
            <div>
              <div style="font-size:13px; font-weight:700; color:#111827;">Google Pay / PhonePe</div>
              <div style="font-size:11px; color:#64748B;">amankuril@okhdfcbank</div>
            </div>
          </div>
          <span style="font-size:12px; font-weight:700; color:#FF6B00; cursor:pointer;">Change ➔</span>
        </div>
      </div>

      <!-- Coupon -->
      <div class="card" style="margin-bottom:14px; padding:14px; display:flex; justify-content:space-between; align-items:center;">
        <div style="display:flex; align-items:center; gap:10px;">
          <span style="font-size:18px;">🏷️</span>
          <div>
            <div style="font-size:13px; font-weight:700; color:#111827;">WELCOME20 Applied</div>
            <div style="font-size:11px; color:#059669; font-weight:600;">You saved ₹30 on this ride</div>
          </div>
        </div>
        <span style="color:#94A3B8;">➔</span>
      </div>

      <!-- Price Total Row -->
      <div style="display:flex; justify-content:space-between; align-items:baseline; margin-bottom:16px; padding:0 4px;">
        <div>
          <div style="font-size:12px; color:#64748B;">Total Fare</div>
          <div style="font-size:11px; color:#059669;">Taxes & toll included</div>
        </div>
        <div style="font-size:26px; font-weight:800; color:#111827;">₹149</div>
      </div>

      <!-- Book CTA -->
      <button class="btn-primary">
        Book Ride Now ➔
      </button>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 5: ACTIVE RIDE (TRACKING)
       ============================================== -->
  <div class="phone" id="screen-5">
    <div class="notch"></div>
    <div class="status-bar light-text" style="position:absolute; top:0; left:0; right:0; z-index:50;">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content">
      <!-- Full Map -->
      <div style="position:absolute; top:0; left:0; right:0; bottom:0; background:#EBF0F5;">
        <svg style="width:100%; height:100%;" viewBox="0 0 380 800">
          <path d="M-50 200 L450 300" stroke="#CBD5E1" stroke-width="16" fill="none"/>
          <path d="M120 -50 L160 850" stroke="#CBD5E1" stroke-width="20" fill="none"/>
          <path d="M-50 500 L450 420" stroke="#CBD5E1" stroke-width="14" fill="none"/>
          <!-- Active Heading Path -->
          <path d="M300 240 Q220 300 160 380" stroke="#2563EB" stroke-width="6" stroke-linecap="round" fill="none"/>
          <!-- User Pickup Pin -->
          <circle cx="160" cy="380" r="12" fill="#059669" stroke="#fff" stroke-width="4"/>
          <!-- Driver Moving Pin -->
          <circle cx="300" cy="240" r="14" fill="#FF6B00" stroke="#fff" stroke-width="4"/>
        </svg>
      </div>

      <!-- Top Floating Arrival Status Banner -->
      <div style="position:relative; z-index:40; margin:54px 16px 0; background:#111827; border-radius:20px; padding:14px 18px; color:#fff; display:flex; align-items:center; gap:12px; box-shadow:0 12px 28px rgba(0,0,0,0.25);">
        <div style="width:40px; height:40px; border-radius:12px; background:#FF6B00; display:flex; align-items:center; justify-content:center; font-size:20px;">🚕</div>
        <div style="flex:1;">
          <div style="font-size:14px; font-weight:800; color:#FFFFFF;">Your ride is on the way!</div>
          <div style="font-size:12px; color:#94A3B8;">Arriving in <b style="color:#FACC15;">3 min</b> • 1.2 km away</div>
        </div>
      </div>

      <!-- Bottom Driver Card -->
      <div style="position:absolute; bottom:0; left:0; right:0; background:#FFFFFF; border-top-left-radius:28px; border-top-right-radius:28px; padding:18px 20px 24px; box-shadow:0 -10px 30px rgba(0,0,0,0.12); z-index:40;">
        <div style="width:36px; height:4px; background:#E2E8F0; border-radius:2px; margin:0 auto 14px;"></div>
        
        <!-- Driver Row -->
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
          <div style="display:flex; align-items:center; gap:12px;">
            <div style="width:48px; height:48px; border-radius:50%; background:#E2E8F0; border:2px solid #FF6B00; display:flex; align-items:center; justify-content:center; font-size:22px;">👨‍✈️</div>
            <div>
              <div style="font-size:16px; font-weight:800; color:#111827;">Rohit Kumar</div>
              <div style="font-size:12px; color:#64748B; display:flex; align-items:center; gap:4px;">
                <span style="color:#F59E0B;">★ 4.8</span> (5.2k rides)
              </div>
            </div>
          </div>
          <div style="display:flex; gap:8px;">
            <div class="icon-circle" style="background:#FFF4EC; color:#FF6B00; width:40px; height:40px;">
              <svg class="feather" viewBox="0 0 24 24"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
            </div>
            <div class="icon-circle" style="width:40px; height:40px;">
              <svg class="feather" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            </div>
          </div>
        </div>

        <!-- Vehicle Details & OTP -->
        <div style="background:#F8FAFC; border-radius:14px; padding:12px 14px; display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">
          <div>
            <div style="font-size:14px; font-weight:800; color:#111827;">KA03MG7281</div>
            <div style="font-size:12px; color:#64748B;">White Swift Dzire</div>
          </div>
          <div style="background:#FEFCE8; border:1px solid #FACC15; padding:6px 12px; border-radius:10px; text-align:right;">
            <div style="font-size:10px; font-weight:700; color:#854D0E; text-transform:uppercase;">START OTP</div>
            <div style="font-size:15px; font-weight:800; color:#111827; letter-spacing:1px;">4829</div>
          </div>
        </div>

        <!-- Action Buttons -->
        <div style="display:flex; gap:10px;">
          <button class="btn-outline" style="flex:1; padding:12px;">
            <svg class="feather" style="width:16px; margin-right:6px;" viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
            Share Ride
          </button>
          <button class="btn-outline" style="flex:1; padding:12px; color:#DC2626; border-color:#FEE2E2; background:#FEF2F2;">
            Cancel Ride
          </button>
        </div>
      </div>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 6: RIDE BOOKED SUCCESSFULLY (MODAL)
       ============================================== -->
  <div class="phone" id="screen-6">
    <div class="notch"></div>
    <div class="status-bar light-text" style="position:absolute; top:0; left:0; right:0; z-index:50;">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content" style="background:rgba(17, 24, 39, 0.7); display:flex; align-items:center; justify-content:center; padding:20px;">
      <!-- Modal Box -->
      <div style="background:#FFFFFF; border-radius:28px; width:100%; padding:28px 20px; text-align:center; box-shadow:0 20px 40px rgba(0,0,0,0.3); animation:pop 0.3s ease;">
        <!-- Success Badge -->
        <div style="width:72px; height:72px; border-radius:50%; background:#ECFDF5; border:3px solid #10B981; margin:0 auto 18px; display:flex; align-items:center; justify-content:center; color:#059669;">
          <svg style="width:36px; height:36px; stroke-width:3;" class="feather" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
        </div>

        <div style="font-size:20px; font-weight:800; color:#111827; margin-bottom:6px;">Ride Booked Successfully!</div>
        <div style="font-size:13px; color:#64748B; margin-bottom:20px;">Your ride is on the way. Driver Rohit Kumar is arriving in 3 mins.</div>

        <!-- OTP Highlight -->
        <div style="background:#FFF4EC; border:1.5px dashed #FF6B00; border-radius:16px; padding:12px; margin-bottom:20px;">
          <div style="font-size:11px; font-weight:700; color:#FF5100; text-transform:uppercase;">Share this OTP with Driver</div>
          <div style="font-size:24px; font-weight:800; color:#111827; letter-spacing:3px; margin-top:2px;">4829</div>
        </div>

        <button class="btn-primary" style="margin-bottom:10px;">
          View Ride Details ➔
        </button>
        <button class="btn-outline">
          Done
        </button>
      </div>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 7: RIDE COMPLETED & RATING
       ============================================== -->
  <div class="phone" id="screen-7">
    <div class="notch"></div>
    <div class="status-bar dark-text">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content" style="padding:16px 20px 24px; text-align:center;">
      <!-- Celebration Icon -->
      <div style="margin:20px auto 14px; position:relative; width:80px; height:80px;">
        <div style="width:80px; height:80px; border-radius:50%; background:#ECFDF5; border:3px solid #10B981; display:flex; align-items:center; justify-content:center; color:#059669; margin:0 auto;">
          <svg style="width:40px; height:40px; stroke-width:3;" class="feather" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
      </div>

      <div style="font-size:22px; font-weight:800; color:#111827; margin-bottom:4px;">Ride Completed!</div>
      <div style="font-size:13px; color:#64748B; margin-bottom:20px;">Thanks for riding with SuperApp</div>

      <!-- Fare Card -->
      <div class="card" style="margin-bottom:20px; padding:18px;">
        <div style="font-size:12px; color:#64748B; margin-bottom:4px;">Total Fare Paid</div>
        <div style="font-size:32px; font-weight:800; color:#111827;">₹149</div>
        <div style="font-size:12px; color:#059669; font-weight:600; margin-top:4px;">Paid via UPI (Google Pay)</div>
        <div style="margin-top:10px; font-size:12px; font-weight:700; color:#FF6B00; cursor:pointer;">View Detailed Bill ➔</div>
      </div>

      <!-- Rating Section -->
      <div class="card" style="margin-bottom:auto; padding:16px;">
        <div style="font-size:14px; font-weight:700; color:#111827; margin-bottom:12px;">How was your ride with Rohit?</div>
        <!-- 5 Golden Stars -->
        <div style="display:flex; justify-content:center; gap:8px; font-size:28px; color:#F59E0B; margin-bottom:14px;">
          <span>★</span><span>★</span><span>★</span><span>★</span><span>★</span>
        </div>
        <!-- Feedback Chips -->
        <div style="display:flex; flex-wrap:wrap; justify-content:center; gap:8px;">
          <span class="badge-tag orange" style="padding:6px 12px; border-radius:999px;">✓ Clean Cab</span>
          <span class="badge-tag orange" style="padding:6px 12px; border-radius:999px;">✓ Polite Driver</span>
          <span class="badge-tag orange" style="padding:6px 12px; border-radius:999px;">✓ On Time</span>
        </div>
      </div>

      <!-- Buttons -->
      <div style="margin-top:16px; display:flex; flex-direction:column; gap:10px;">
        <button class="btn-primary">Rate Driver</button>
        <button class="btn-outline">Back to Home</button>
      </div>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 8: RIDE HISTORY
       ============================================== -->
  <div class="phone" id="screen-8">
    <div class="notch"></div>
    <div class="status-bar dark-text">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content" style="padding:10px 18px 20px;">
      <!-- Header -->
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
        <div class="icon-circle" style="width:36px; height:36px;">
          <svg class="feather" viewBox="0 0 24 24"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
        </div>
        <div style="font-size:16px; font-weight:800; color:#111827;">Ride History</div>
        <div class="icon-circle" style="width:36px; height:36px;">
          <svg class="feather" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        </div>
      </div>

      <!-- Filter Tabs -->
      <div style="background:#F1F5F9; border-radius:14px; padding:4px; display:flex; gap:4px; margin-bottom:14px;">
        <div style="flex:1; background:#111827; color:#fff; text-align:center; padding:8px; border-radius:10px; font-size:12px; font-weight:700;">All</div>
        <div style="flex:1; color:#64748B; text-align:center; padding:8px; border-radius:10px; font-size:12px; font-weight:600;">Completed</div>
        <div style="flex:1; color:#64748B; text-align:center; padding:8px; border-radius:10px; font-size:12px; font-weight:600;">Cancelled</div>
      </div>

      <!-- History List -->
      <div style="display:flex; flex-direction:column; gap:10px;">
        <!-- Item 1 -->
        <div class="card" style="padding:14px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:18px;">🚕</span>
              <div>
                <div style="font-size:13px; font-weight:700; color:#111827;">Today, 09:15 PM</div>
                <div style="font-size:11px; color:#64748B;">Old Palasia ➔ Vijay Nagar</div>
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:15px; font-weight:800; color:#111827;">₹149</div>
              <span class="badge-tag green">Completed</span>
            </div>
          </div>
        </div>

        <!-- Item 2 -->
        <div class="card" style="padding:14px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:18px;">🚗</span>
              <div>
                <div style="font-size:13px; font-weight:700; color:#111827;">Today, 06:20 PM</div>
                <div style="font-size:11px; color:#64748B;">Indore Junction ➔ Palasia</div>
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:15px; font-weight:800; color:#111827;">₹132</div>
              <span class="badge-tag green">Completed</span>
            </div>
          </div>
        </div>

        <!-- Item 3 -->
        <div class="card" style="padding:14px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:18px;">🛺</span>
              <div>
                <div style="font-size:13px; font-weight:700; color:#111827;">Yesterday, 07:45 PM</div>
                <div style="font-size:11px; color:#64748B;">Bhanwarkuan ➔ 56 Dukan</div>
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:15px; font-weight:800; color:#111827;">₹85</div>
              <span class="badge-tag green">Completed</span>
            </div>
          </div>
        </div>

        <!-- Item 4 -->
        <div class="card" style="padding:14px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:18px;">🚕</span>
              <div>
                <div style="font-size:13px; font-weight:700; color:#111827;">15 Nov, 09:10 PM</div>
                <div style="font-size:11px; color:#64748B;">Indore ➔ Rajendra Nagar</div>
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:15px; font-weight:800; color:#111827;">₹148</div>
              <span class="badge-tag green">Completed</span>
            </div>
          </div>
        </div>

        <!-- Item 5 (Cancelled) -->
        <div class="card" style="padding:14px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:18px;">🚗</span>
              <div>
                <div style="font-size:13px; font-weight:700; color:#111827;">12 Nov, 02:15 PM</div>
                <div style="font-size:11px; color:#64748B;">Airport ➔ Palasia</div>
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:15px; font-weight:800; color:#64748B;">₹180</div>
              <span class="badge-tag red">Cancelled</span>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 9: APPLY COUPON
       ============================================== -->
  <div class="phone" id="screen-9">
    <div class="notch"></div>
    <div class="status-bar dark-text">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content" style="padding:10px 18px 20px;">
      <!-- Header -->
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">
        <div class="icon-circle" style="width:36px; height:36px;">
          <svg class="feather" viewBox="0 0 24 24"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
        </div>
        <div style="font-size:16px; font-weight:800; color:#111827;">Apply Coupon</div>
        <div style="width:36px;"></div>
      </div>

      <!-- Code Input Box -->
      <div style="background:#FFFFFF; border-radius:16px; padding:6px 6px 6px 14px; border:1.5px solid #E2E8F0; display:flex; align-items:center; justify-content:space-between; margin-bottom:18px;">
        <input type="text" placeholder="Enter Coupon Code" value="WELCOME20" style="border:none; outline:none; font-size:14px; font-weight:700; color:#111827; width:65%;" readonly>
        <button style="background:#111827; color:#fff; font-size:12px; font-weight:700; padding:10px 18px; border-radius:12px; border:none; cursor:pointer;">APPLY</button>
      </div>

      <div style="font-size:14px; font-weight:800; color:#111827; margin-bottom:12px;">Available Coupons</div>

      <!-- Coupon List -->
      <div style="display:flex; flex-direction:column; gap:12px;">
        <!-- Coupon 1 -->
        <div class="card" style="display:flex; justify-content:space-between; align-items:center; padding:14px;">
          <div style="display:flex; align-items:center; gap:12px;">
            <div style="width:40px; height:40px; border-radius:12px; background:#EFF6FF; display:flex; align-items:center; justify-content:center; color:#2563EB; font-size:18px;">🏷️</div>
            <div>
              <div style="font-size:14px; font-weight:800; color:#111827;">RIDE10</div>
              <div style="font-size:12px; font-weight:700; color:#059669;">Get 10% OFF up to ₹50</div>
              <div style="font-size:10px; color:#64748B; margin-top:2px;">Valid on all cab & auto rides</div>
            </div>
          </div>
          <button style="background:#111827; color:#fff; font-size:11px; font-weight:700; padding:8px 14px; border-radius:10px; border:none;">Apply</button>
        </div>

        <!-- Coupon 2 (SuperApp Special) -->
        <div class="card" style="border:1.5px solid #FF6B00; background:#FFFBF8; display:flex; justify-content:space-between; align-items:center; padding:14px;">
          <div style="display:flex; align-items:center; gap:12px;">
            <div style="width:40px; height:40px; border-radius:12px; background:#FFF4EC; display:flex; align-items:center; justify-content:center; color:#FF6B00; font-size:18px;">🔥</div>
            <div>
              <div style="font-size:14px; font-weight:800; color:#111827;">WELCOME20</div>
              <div style="font-size:12px; font-weight:700; color:#FF5100;">Get 20% OFF up to ₹100</div>
              <div style="font-size:10px; color:#64748B; margin-top:2px;">Special offer on first 3 rides</div>
            </div>
          </div>
          <button style="background:linear-gradient(135deg, #FF7A1A 0%, #FF5100 100%); color:#fff; font-size:11px; font-weight:700; padding:8px 14px; border-radius:10px; border:none; box-shadow:0 4px 10px rgba(255,107,0,0.3);">Apply</button>
        </div>

        <!-- Coupon 3 -->
        <div class="card" style="display:flex; justify-content:space-between; align-items:center; padding:14px;">
          <div style="display:flex; align-items:center; gap:12px;">
            <div style="width:40px; height:40px; border-radius:12px; background:#FEFCE8; display:flex; align-items:center; justify-content:center; color:#CA8A04; font-size:18px;">⭐</div>
            <div>
              <div style="font-size:14px; font-weight:800; color:#111827;">SUPERAPP</div>
              <div style="font-size:12px; font-weight:700; color:#059669;">Get ₹30 Cashback in Wallet</div>
              <div style="font-size:10px; color:#64748B; margin-top:2px;">On all rides above ₹120</div>
            </div>
          </div>
          <button style="background:#111827; color:#fff; font-size:11px; font-weight:700; padding:8px 14px; border-radius:10px; border:none;">Apply</button>
        </div>
      </div>

      <div style="text-align:center; margin-top:auto; font-size:11px; color:#94A3B8;">One coupon can be applied per ride</div>
    </div>
    <div class="home-bar"></div>
  </div>

  <!-- ==============================================
       SCREEN 10: PROFILE & ACCOUNT
       ============================================== -->
  <div class="phone" id="screen-10">
    <div class="notch"></div>
    <div class="status-bar dark-text">
      <span>9:41</span>
      <div class="status-bar-icons">
        <svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9 0 2.12.74 4.07 1.97 5.61L12 22l7.03-4.39C20.26 16.07 21 14.12 21 12c0-4.97-4.03-9-9-9z"/></svg>
        <svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>
        <svg viewBox="0 0 24 24"><rect x="2" y="7" width="18" height="10" rx="2"/><circle cx="21" cy="12" r="1.5"/></svg>
      </div>
    </div>
    <div class="screen-content" style="padding:10px 18px 20px;">
      <!-- Profile Header Card -->
      <div class="card" style="display:flex; justify-content:space-between; align-items:center; padding:16px; margin-bottom:14px;">
        <div style="display:flex; align-items:center; gap:12px;">
          <div class="user-avatar" style="width:48px; height:48px; font-size:18px;">RM</div>
          <div>
            <div style="font-size:16px; font-weight:800; color:#111827;">Aman Kuril</div>
            <div style="font-size:12px; color:#64748B;">+91 98765 43210</div>
          </div>
        </div>
        <div class="icon-circle" style="width:34px; height:34px;">
          <svg class="feather" style="width:14px;" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
        </div>
      </div>

      <!-- SuperApp Pass Banner -->
      <div style="background:linear-gradient(135deg, #FF7A1A 0%, #FF5100 100%); border-radius:18px; padding:14px 16px; color:#fff; display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; box-shadow:0 8px 18px rgba(255, 107, 0, 0.28);">
        <div>
          <div style="font-size:13px; font-weight:800;">Ride More, Save More</div>
          <div style="font-size:11px; opacity:0.9;">SuperApp Pass: 15% OFF all rides</div>
        </div>
        <div style="font-size:24px;">🚕</div>
      </div>

      <!-- Menu Options -->
      <div class="card" style="padding:4px 16px; display:flex; flex-direction:column;">
        <!-- Option 1 -->
        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid #F1F5F9;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-size:16px;">🚗</span>
            <span style="font-size:13px; font-weight:700; color:#111827;">Ride History</span>
          </div>
          <span style="color:#94A3B8;">➔</span>
        </div>
        <!-- Option 2 -->
        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid #F1F5F9;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-size:16px;">🎟️</span>
            <span style="font-size:13px; font-weight:700; color:#111827;">My Coupons</span>
          </div>
          <span style="color:#94A3B8;">➔</span>
        </div>
        <!-- Option 3 -->
        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid #F1F5F9;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-size:16px;">💳</span>
            <span style="font-size:13px; font-weight:700; color:#111827;">Payment Methods & Wallet</span>
          </div>
          <span style="color:#94A3B8;">➔</span>
        </div>
        <!-- Option 4 -->
        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid #F1F5F9;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-size:16px;">📍</span>
            <span style="font-size:13px; font-weight:700; color:#111827;">Saved Addresses</span>
          </div>
          <span style="color:#94A3B8;">➔</span>
        </div>
        <!-- Option 5 -->
        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid #F1F5F9;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-size:16px;">🎧</span>
            <span style="font-size:13px; font-weight:700; color:#111827;">Help & Support</span>
          </div>
          <span style="color:#94A3B8;">➔</span>
        </div>
        <!-- Option 6 -->
        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid #F1F5F9;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-size:16px;">ℹ️</span>
            <span style="font-size:13px; font-weight:700; color:#111827;">About Us</span>
          </div>
          <span style="color:#94A3B8;">➔</span>
        </div>
        <!-- Logout -->
        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 0;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-size:16px;">🚪</span>
            <span style="font-size:13px; font-weight:700; color:#DC2626;">Log Out</span>
          </div>
          <span style="color:#DC2626;">➔</span>
        </div>
      </div>
    </div>
    <div class="home-bar"></div>
  </div>

</div>
</body>
</html>
"""

with open(HTML_FILE, "w", encoding="utf-8") as f:
    f.write(html_content)

print(f"HTML generated at {HTML_FILE}")

# Take the screenshot using Headless Chrome
print("Capturing Master Showcase Screenshot...")
cmd = [
    CHROME,
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--hide-scrollbars",
    "--window-size=2080,1860",
    f"--screenshot={OUTPUT_SHOWCASE}",
    f"file:///{HTML_FILE.replace('\\', '/')}"
]
subprocess.run(cmd, check=True)
print(f"Master Showcase saved to {OUTPUT_SHOWCASE}")

# Copy to merged as well
shutil.copy(OUTPUT_SHOWCASE, OUTPUT_MERGED)
print(f"Copied to {OUTPUT_MERGED}")

# Also copy to Artifact directory so it can be previewed/embedded
artifact_dest = os.path.join(ARTIFACT_DIR, "taxi_screens_showcase.png")
shutil.copy(OUTPUT_SHOWCASE, artifact_dest)
print(f"Copied to Artifact directory: {artifact_dest}")
