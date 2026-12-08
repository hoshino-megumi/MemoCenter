const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('memoDesktop', {
  available: true,
  setTopmost: (value) => ipcRenderer.invoke('focus:topmost', value),
  openFocus: () => ipcRenderer.invoke('app:open-focus'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  openMain: (query) => ipcRenderer.invoke('app:open-main', query),
  openMemo: (id) => ipcRenderer.invoke('app:open-memo', id),
  setTheme: (theme) => ipcRenderer.invoke('app:set-theme', theme),
  /**
   * 主进程通知渲染进程「该刷新了」（从托盘/最小化唤回主窗时触发）。
   *
   * 必须返回取消订阅函数：页面反复显示会重复挂载 effect，
   * 不取消就会累积监听器，一次 show 触发 N 次刷新。
   * @param {() => void} cb
   * @returns {() => void} 取消订阅
   */
  onRefresh: (cb) => {
    const handler = () => cb()
    ipcRenderer.on('app:refresh', handler)
    return () => ipcRenderer.removeListener('app:refresh', handler)
  }
})
