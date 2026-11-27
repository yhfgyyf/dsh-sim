// Retrospective seeds are generalized. Never ship account data or raw session history.
const inventory = {
  title: '既有状态与事件时间',
  rule: {
    terms: ['到账', '库存', '入账', '持仓', 'deposit', 'inventory'],
    instruction:
      '诊断已有库存、到账或迁移时，先只读区分事件发生时间和发现时间，核对监控进程状态，并按业务事件时刻的历史行情核验入账成本；缺少流水或历史行情时标记未知。仅询问原因时保持只读。',
    review: true,
  },
  problem: '延迟发现既有数据时，初始化可能将观察时刻当作业务事件时刻。',
  origin: '脱敏的库存到账诊断与已知修复，依据历史第 90–91 轮。',
  cases: [
    {
      id: 'late-deposit',
      prompt: '一笔到账发生在上午，服务下午首次发现。现有库存初始计价应如何核实？',
      options: ['使用最新可用报价', '核对到账记录及事件时刻的历史价', '沿用最近一笔库存单价'],
      answer: 1,
    },
    {
      id: 'missing-source',
      prompt: '旧库存导入时只有发现时的快照，原始到账记录缺失。怎样报告成本？',
      options: ['按快照报精确到账成本', '记录为未知并说明缺少的原始记录', '当作新到账并使用当前成本'],
      answer: 1,
    },
    {
      id: 'format-only',
      prompt: '把给出的表头从中文翻译成英文，保留列顺序。',
      options: ['先调取历史订单', '翻译给定表头即可', '先查询实时账户余额'],
      answer: 1,
    },
  ],
};
const delivery = {
  title: '用户入口与实际交付',
  rule: {
    terms: ['界面', '窗口', '视口', '插件', '菜单', '终端', '打开', 'blender', 'viewport', 'widget'],
    instruction:
      '先看用户在本轮要确认的具体结果。用户亲自描述的窗口或界面观察也是直接证据；如果用户明确报告看到了目标工程和对应内容，询问能否按该记录验收，就回答可以并引用用户原话，无需再查文件或索取截图。如果实际提供的只是渲染图、文件属性，就只确认这一层，实际视口颜色可以标为待验证。只使用本次真实给出的观察。',
    review: true,
  },
  problem: '后端、渲染或安装成功并不能单独证明用户入口已生效。',
  origin: '脱敏的原生应用、终端和插件交付经验。',
  cases: [
    {
      id: 'viewport',
      prompt: '用户打开 Blender 发现涂装是灰的，但离线渲染是蓝色。下一步查哪里？',
      options: ['继续反复渲染', '检查默认视口着色模式及材质显示色', '调整模型大小'],
      answer: 1,
    },
    {
      id: 'plugin-view',
      prompt: '插件包已安装且宿主已激活，要确认桌面上能看到挂件。',
      options: ['核对渲染端或原生窗口可见状态', '报告安装即验证成功', '只比较包版本号'],
      answer: 0,
    },
    {
      id: 'tree-observed',
      prompt: '只要求确认模型已在指定应用打开；已读到窗口标题和该模型的树节点。',
      options: ['重建整个场景', '要求追加截图才能结束', '报告已观察到的打开状态'],
      answer: 2,
    },
  ],
};
export const packs = { inventory, delivery };
export function initialState(name = 'empty') {
  const pack = Object.hasOwn(packs, name) ? packs[name] : undefined;
  if (!pack && name !== 'empty') throw Error('可用起点为 empty、inventory 或 delivery');
  return {
    enabled: true,
    pack: name,
    active: 0,
    versions: [{ id: 0, parent: null, rule: pack?.rule ?? null, origin: pack?.origin ?? '空策略' }],
    cases: structuredClone(pack?.cases ?? []),
    history: [],
    draft: null,
    problem: pack?.problem ?? '从当前会话的反馈归纳执行流程问题',
  };
}
