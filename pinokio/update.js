module.exports = {
  run: [
    {
      method: "shell.run",
      params: {
        message: "git pull"
      }
    },
    {
      method: "shell.run",
      params: {
        path: "app",
        env: {
          ELECTRON_SKIP_BINARY_DOWNLOAD: "1"
        },
        message: [
          "git pull",
          "npm install",
          "npm run build",
        ]
      }
    }
  ]
}
