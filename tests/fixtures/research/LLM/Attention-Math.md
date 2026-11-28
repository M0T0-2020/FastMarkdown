---
title: Scaled Dot-Product Attention と FlashAttention の計算量解析
category: LLM
tags:
  - Transformer
  - Attention
  - CUDA
---

# Scaled Dot-Product Attention とメモリ階層

## 1. 標準的な Attention の数式定義

クエリ $Q \in \mathbb{R}^{N \times d_k}$、キー $K \in \mathbb{R}^{N \times d_k}$、バリュー $V \in \mathbb{R}^{N \times d_v}$ に対して、自己注意機構は以下のように計算される[^1]。

$$
\mathrm{Attention}(Q, K, V) = \mathrm{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V
$$

オンライン Softmax の更新式（Safe Softmax）：

$$
m(x) = \max_i x_i, \quad \ell(x) = \sum_i e^{x_i - m(x)}
$$

## 2. IO計算量の比較

- [x] HBM アクセス回数の削減検証
- [x] Tiling による SRAM 活用
- [ ] FP8 量子化カーネルの評価

[^1]: Vaswani et al., "Attention Is All You Need", NeurIPS 2017.
