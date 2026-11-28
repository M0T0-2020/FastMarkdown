---
title: Matcha-TTS と Conditional Flow Matching の調査ノート
category: speech_synthesis
categories:
  - TTS
  - Generative Models
tags:
  - Flow Matching
  - ODE
  - Acoustic Model
---

# Matcha-TTS と Flow Matching

ニューラルネットワークで速度場を学習し、確率分布間の輸送をモデル化する手法について整理する。

![Flow Matching Diagram](./flow_diagram.svg)

## 1. Conditional Flow Matching (CFM) の定式化

最適輸送（Optimal Transport）経路を用いた Conditional Flow Matching の目的関数は次式で定義される。

$$
\mathcal{L}_{\mathrm{CFM}}(\theta) = \mathbb{E}_{t, x_0, x_1} \left[ \left\| v_\theta(x_t, t) - (x_1 - x_0) \right\|^2 \right]
$$

ここで、時刻 $t \in [0, 1]$ における補間軌道 $x_t$ はガウス事前分布 $x_0 \sim \mathcal{N}(0, I)$ とターゲットメルスペクトログラム $x_1$ の線形補間で与えられる：

$$
x_t = (1 - (1 - \sigma_{\min}) t) x_0 + t x_1
$$

### 特徴と利点

- **連続時間の生成モデル**：拡散モデル（Score-based SDE）と比較して軌道が直線に近くなる
- **ODEに基づくサンプリング**：Euler法やMidpoint法で少ステップ推論が可能
- **省メモリ訓練**：学習時にODEソルバを回す必要がない

## 2. PyTorch 実装スニペット

```python
import torch

def cfm_loss(model, x0: torch.Tensor, x1: torch.Tensor, sigma_min: float = 1e-4) -> torch.Tensor:
    t = torch.rand(x0.size(0), 1, 1, device=x0.device)
    x_t = (1 - (1 - sigma_min) * t) * x0 + t * x1
    u_t = x1 - (1 - sigma_min) * x0
    loss = ((model(x_t, t.squeeze(-1)) - u_t) ** 2).mean()
    return loss
```

## 3. CPU推論速度と音質比較

CPUでの推論速度は従来の拡散型TTSモデル（Grad-TTS等）と比較して大幅に高速化されており、NFE=2〜4ステップでも高いMOSスコアを維持する。

| モデル | NFE (Steps) | RTF (CPU) | RTF (GPU) | MOS ($\uparrow$) |
| :--- | :---: | :---: | :---: | :---: |
| Grad-TTS | 50 | 1.420 | 0.085 | $4.12 \pm 0.08$ |
| VITS | 1 | 0.062 | 0.012 | $4.18 \pm 0.07$ |
| **Matcha-TTS** | **4** | **0.048** | **0.009** | **$4.24 \pm 0.06$** |

## 4. 推論パイプライン構造

```mermaid
flowchart LR
    A["テキスト入力 / 音素列"] --> B["Text Encoder + Duration Predictor"]
    B --> C["平均メル予測 μ"]
    C --> D["OT-CFM Decoder (ODE Solver)"]
    D --> E["HiFi-GAN Vocoder"]
    E --> F["音声波形出力"]
```
