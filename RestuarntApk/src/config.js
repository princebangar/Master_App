// The deployed API (plain http for now, so the manifest allows cleartext traffic until the server has https).
// For local dev use `adb reverse tcp:5000 tcp:5000` and 'http://localhost:5000/api/v1'.
// Debug build (Metro, `__DEV__`): this PC's Wi-Fi IP (phone on the same Wi-Fi; change it if the PC's IP changes: `ipconfig`).
const DEV_API = 'http://192.168.1.17:5000/api/v1'; // Wi-Fi (this PC's IP); over USB: 'http://localhost:5000/api/v1' with `adb reverse tcp:5000 tcp:5000`
// Release build: the deployed server.
const DEPLOYED_API = 'https://aodo.in/api/v1';
export const API_URL = __DEV__ ? DEV_API : DEPLOYED_API;
