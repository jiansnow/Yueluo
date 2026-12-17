/**
 * 应用菜单：**不要用 Electron 默认菜单**。
 *
 * 默认菜单的 Edit → Undo/Redo 绑定了 ⌘Z / ⇧⌘Z，它是原生 role，会在渲染层收到 keydown 之前
 * 把快捷键吃掉（本应用的撤销栈画在 canvas 上，原生 undo 对它毫无意义），表现为「⌘Z 按了没反应」。
 * 这里只保留文本编辑真正需要的剪切/复制/粘贴/全选（IME 输入框、PDF 划词都要用），
 * 撤销/重做交给渲染层自己的 Command 栈。
 */
import { app, Menu, shell, type MenuItemConstructorOptions } from 'electron';

export function installAppMenu(): void {
  const isMac = process.platform === 'darwin';

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新载入' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        ...(isMac ? [{ type: 'separator' as const }, { role: 'front' as const }] : []),
      ],
    },
    {
      role: 'help',
      label: '帮助',
      submenu: [
        {
          label: '本地数据目录',
          click: () => {
            void shell.openPath(app.getPath('documents'));
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
