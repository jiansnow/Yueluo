import {useShortcuts} from '../shortcuts';
import {Icon} from './Ui';

export default function ShortcutHelp({close}:{close:()=>void}){
  const k=useShortcuts();
  const sections=[
    {title:'鼠标滚轮',rows:[
      ['切换上下滚动 / 缩放','单击鼠标中键'],
      ['导图居中（仅已展开卡片）','双击鼠标中键'],
      ['按住按键缩放',k.mod+' + 滚轮'],
    ]},
    {title:'视图与查找',rows:[
      ['导图 / 并排 / 文档',k.mod+' + 1 / 2 / 3'],
      ['全文搜索',k.search],['搜索导图',k.find],
      ['上一页 / 下一页','Page Up / Page Down'],
    ]},
    {title:'卡片操作',rows:[
      ['新建下级 / 同级','Tab / '+k.enter],
      ['编辑卡片 / 选框','双击，卡片也可按 F2'],
      ['保存并关闭','Esc 或 '+k.save],
      ['撤销',k.undo],['重做',k.redo],
      ['选择上级 / 下级','← / →'],['居中选中卡片','空格键'],
      ['删除选中卡片',k.mac?'Delete':'Delete 或 Backspace'],
    ]},
    {title:'拖拽与摘录',rows:[
      ['独立卡片','右键卡片 → 独立卡片'],
      ['独立卡片忽略吸附',k.alt+' + 拖动'],
      ['同级排序 / 加入下级','接触上下边 / 侧边'],
      ['切换拖拽方式','导图底部 → 拖拽'],
      ['框选 / 取消框选',k.box+' / 右键'],
      ['调整选框大小','单击后拖动控制点'],['同级摘录','Shift + 框选'],
    ]},
  ];
  return <div className="overlay" onClick={close}>
    <div className="modal shortcut-sheet" role="dialog" aria-modal="true" aria-label="快捷键" onClick={e=>e.stopPropagation()}>
      <header className="modal-head"><h2>阅读快捷键 <small>{k.platform}</small></h2>
        <button className="icon-btn" title="关闭" onClick={close}><Icon name="X"/></button>
      </header>
      <div className="modal-body">
        {sections.map(({title,rows},i)=><section key={title}>
          <h3>{title}</h3>
          {rows.map(([action,shortcut])=><div className="keyline" key={action}><span>{action}</span><kbd>{shortcut}</kbd></div>)}
          {i===0&&<p>导图和 PDF 分别记住滚轮模式，也可以点击工具栏的鼠标按钮切换。</p>}
        </section>)}
      </div>
    </div>
  </div>;
}
