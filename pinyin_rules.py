#!/usr/bin/env python3
"""把中文文本转成 DashScope hot_fix 注音规则（逐字一条）。
用法: pinyin_rules.py <tone_mode> <text>
tone_mode: keep | all1 | all4 | alt14 | alt41
输出: JSON 数组 [{"字": "pin1"}, ...]
"""
import json, re, sys
from pypinyin import lazy_pinyin, Style

def base(ch):
    py = lazy_pinyin(ch, style=Style.TONE3, neutral_tone_with_five=True)[0]
    return re.sub(r'\d$', '', py) or py

def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else 'keep'
    text = sys.argv[2] if len(sys.argv) > 2 else ''
    chars = [c for c in text if re.match(r'[\u4e00-\u9fff]', c)]
    def tone_for(i):
        if mode == 'all1': return '1'
        if mode == 'all4': return '4'
        if mode == 'alt14': return '1' if i % 2 == 0 else '4'
        if mode == 'alt41': return '4' if i % 2 == 0 else '1'
        return None

    # 逐词模式：单字规则引擎经常不生效，改成按词/按 2 字块整体注音
    if mode.startswith('word') or mode.startswith('chunk'):
        tone = '1' if mode.endswith('1') else ('4' if mode.endswith('4') else None)
        if tone is None:
            tone = '1'
        words = []
        if mode.startswith('word'):
            try:
                import jieba  # 可选依赖
                words = [w for w in jieba.cut(text) if re.search(r'[\u4e00-\u9fff]', w)]
            except Exception:
                words = []
        if not words:
            words = [text[i:i+2] for i in range(0, len(text), 2)]
        rules = []
        for w in words:
            w = ''.join(c for c in w if re.match(r'[\u4e00-\u9fff]', c))
            if len(w) < 1:
                continue
            spell = ' '.join(f'{base(c)}{tone}' for c in w)
            rules.append({w: spell})
        print(json.dumps(rules, ensure_ascii=False))
        return

    rules = []
    for i, ch in enumerate(chars):
        tone = tone_for(i)
        if tone:
            rules.append({ch: f'{base(ch)}{tone}'})
    print(json.dumps(rules, ensure_ascii=False))

if __name__ == '__main__':
    main()
