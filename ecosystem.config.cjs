// cd backend && pm2 start ecosystem.config.cjs   (keeps the app running and restarts it on crash/reboot)
module.exports = {
  apps: [{ name: "cashhaito", script: "src/index.js", cwd: __dirname, instances: 1, env: { NODE_ENV: "production" } }],
};
