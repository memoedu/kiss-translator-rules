# kiss-translator-rules

- 代码提交、PR 合并、同步与共享边界遵守 [CONTRIBUTING.md](CONTRIBUTING.md)。历史任务授权、私人账号及生产数据权限不随源码共享转移给其他成员或 Agent。

## 合并前验证

向 `main` 的改动通过 PR 提交。用 Chrome 及 playwright-core 运行 `.github/ci/test_quiz.cjs`。合成 Quiz 验证切题扫描、选择器以及原有公式和输入控件。 仅在当前候选提交的 GitHub Actions 检查 `pr-gate` 成功、没有冲突或有效的变更请求时合并。更新候选提交后重新验证。

Colab 的正文翻译回归另运行 `.github/ci/test_colab_translation.cjs`。`KISS_USERSCRIPT` 指向 `pr-gate` 固定版本的官方 KISS userscript。测试用本地模拟翻译响应跑完整渲染，核验链接属性、可点击性、原有代码和运行输出。
