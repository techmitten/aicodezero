module.exports = {
  run: [
    {
      when: "{{!exists('app')}}",
      method: "shell.run",
      params: {
        message: [
          "git clone https://github.com/techmitten/aicodezero app",
        ]
      }
    },
    {
      method: "shell.run",
      params: {
        path: "app",
        env: {
          // Electron is only needed for the desktop app; skip its ~100 MB binary download.
          ELECTRON_SKIP_BINARY_DOWNLOAD: "1"
        },
        message: [
          "npm install",
          "npm run build",
        ]
      }
    },
    {
      method: "notify",
      params: {
        html: "AI Code Zero is installed! Click 'Start' to launch."
      }
    }
  ]
}
