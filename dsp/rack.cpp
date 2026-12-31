// One fixed memory per 16 strips. Slot zero also supports single-strip hosts.
// The first four planes contain L/R input/output and optional L/R detector.
constexpr unsigned slots = 16;
struct Channel {
  // Low, narrow bells feed nearly cancelling terms back for thousands of
  // samples. Keep the recurrence in double precision across block restores.
  double z1, z2;
  float prev, lp, dc, pre, det1, det2;
};
struct State {
  Channel ch[2];
  float lp[4][5], fast[6], tail[6], prev[6];
  float envelope, slow, reduction, memory, last, mean;
};
struct alignas(16) Strip {
  float audio[4][128];
  float controls[24][16];
  State effects[24];
};
static Strip racks[slots];
static inline float absf(float v) { return __builtin_fabsf(v); }
static inline float maxf(float x, float y) { return x > y ? x : y; }
static inline float minf(float x, float y) { return x < y ? x : y; }
static inline float soft(float x) {
  x = maxf(-3, minf(3, x));
  return x * (27 + x * x) / (27 + 9 * x * x);
}
// Approximate exp2 using a fourth-order Taylor polynomial on [0,1].
static inline float power(float x, float exponent) {
  union Bits {
    float f;
    unsigned i;
  } value;
  value.f = maxf(1.e-12f, x);
  float e = float(value.i >> 23) - 127;
  value.i = (value.i & 0x7fffff) | 0x3f800000;
  float u = (value.f - 1) / (value.f + 1);
  float log = e + 2.88539f * u * (1 + u * u * (.3333333f + .2f * u * u));
  float t = maxf(-60, minf(12, log * exponent)), n = __builtin_floorf(t);
  float r = (t - n) * .69314718f;
  value.i = unsigned(int(n) + 127) << 23;
  return value.f *
         (1 + r * (1 + r * (.5f + r * (.16666667f + .04166667f * r))));
}
extern "C" {
__attribute__((export_name("reset"))) void reset(unsigned slot) {
  if (slot >= slots) return;
  for (auto &row : racks[slot].effects) row.last = 0;
}
__attribute__((export_name("samples"))) float *samples(unsigned slot) { return slot < slots ? racks[slot].audio[0] : nullptr; }
__attribute__((export_name("params"))) float *params(unsigned slot) { return slot < slots ? racks[slot].controls[0] : nullptr; }
// The UI reconstructs each insert in isolation and restores it in its live slot.
// Keep the state layout opaque to JS, including the detector and filter history.
__attribute__((export_name("state"))) State *state(unsigned slot) { return slot < slots ? racks[slot].effects : nullptr; }
__attribute__((export_name("stateBytes"))) unsigned stateBytes() { return sizeof(State); }
__attribute__((export_name("process"))) void process(int frames, int count,
                                                     int eco, int start, unsigned slot) {
  if (slot >= slots) return;
  auto &io = racks[slot].audio;
  auto &param = racks[slot].controls;
  auto &state = racks[slot].effects;
  if (frames < 1 || frames > 128 || count > 24 || start < 0)
    return;
  for (int j = start; j < count; j++) {
    const float *p = param[j];
    const int k = int(p[0]); // See kernelKinds in src/kernel.ts
    const float mix = p[1], g = p[2], a = p[3], r = p[4], th = p[5],
                slope = p[6];
    if (!k || !mix)
      continue;
    auto &s = state[j];
    if (s.last != k) {
      s = State{};
      s.last = k;
      s.reduction = 1;
    }
    int i = 0;
#ifdef __wasm_simd128__
    // Independent frames. Preserve the scalar recurrence in every stateful filter.
    if (k == 1 || k == 12) {
      using Vec = float __attribute__((vector_size(16), may_alias));
      for (; i + 4 <= frames; i += 4) {
        Vec &l = *reinterpret_cast<Vec *>(&io[0][i]);
        Vec &r0 = *reinterpret_cast<Vec *>(&io[1][i]);
        const Vec side = (l - r0) * .5f;
        const Vec left = k == 1 ? l * g : l + side * (g - 1.f);
        const Vec right = k == 1 ? r0 * g : r0 - side * (g - 1.f);
        l += mix * (left - l);
        r0 += mix * (right - r0);
      }
    }
#endif
    for (; i < frames; i++) {
      const int key = p[7] ? 2 : 0;
      float peak = maxf(absf(io[key][i]), absf(io[key + 1][i]));
      float side = (io[0][i] - io[1][i]) * .5f;
      if (k == 11)
        s.mean += p[13] * (side - s.mean);
      // Complementary six-band analysis, with one linked detector per band.
      // Detector input is independent from the source for side-chain ducking.
      if (k >= 20 && k <= 22) {
        float out[2] = {}, last[4] = {};
        for (int band = 0; band < 6; ++band) {
          float part[4] = {};
          for (int c = 0; c < (key ? 4 : 2); ++c) {
            float x = io[c][i];
            if (band < 5) {
              float &z = s.lp[c][band];
              z += (x - z) * p[8+band];
              x = z;
            }
            part[c] = x - last[c];
            last[c] = x;
          }
          float level = maxf(absf(part[key]), absf(part[key+1]));
          float &fast = s.fast[band], &tail = s.tail[band];
          fast += (level-fast) * (level > fast ? a : minf(1, r*6));
          tail += (fast-tail) * (fast > tail ? r*2 : r*.5f);
          float env = 1;
          if (k == 20) env -= p[6] * fast/(fast+th);
          if (k == 21) {
            float late = maxf(0, (tail-fast)/(tail+th*.2f));
            env -= p[6] * minf(1, late*1.8f);
          }
          if (k == 22) {
            float transient = minf(1, maxf(0, (fast-tail)/(fast+0.0007f)));
            env += transient * p[13+band/2];
          }
          float &v = s.prev[band];
          v += ((env - 1)-v)*minf(1,a*2);
          for (int c = 0; c < 2; ++c) out[c] += part[c] * v;
        }
        for (int c=0;c<2;++c) io[c][i] += mix*out[c];
        continue;
      }
      float gain = g;
      if (k >= 2 && k <= 9 || k == 13) {
        // Peak FET, integrating optical cell, RMS VCA and feedback variable-mu.
        if (k == 4 || k == 6)
          peak *= s.reduction;
        if (k == 5) {
          s.mean += (.5f * (io[key][i] * io[key][i] +
                            io[key + 1][i] * io[key + 1][i]) -
                     s.mean) *
                    p[14];
          peak = __builtin_sqrtf(maxf(0, s.mean));
        }
        if (k == 9) {
          peak = 0;
          for (int c = 0; c < 2; c++) {
            auto &v = s.ch[c];
            float detector = io[key + c][i] * p[13];
            float y = detector + v.det1;
            v.det1 = v.det2 - y * p[14];
            v.det2 = -detector - y * p[15];
            peak = maxf(peak, absf(y));
          }
        }
        if (k == 8)
          s.slow += (peak - s.slow) * p[15];
        float release = k == 4 ? r / (1 + 8 * s.memory) : r;
        s.envelope += (peak - s.envelope) * (peak > s.envelope ? a : release);
        s.memory += .00025f * (s.envelope - s.memory);
        float ratio = s.envelope / th;
        if (k == 6)
          ratio = .5f * (ratio +
                         __builtin_sqrtf((ratio - 1) * (ratio - 1) + .36f) + 1);
        float target = ratio > 1 ? power(ratio, -slope) : 1;
        s.reduction +=
            ((k == 4 || k == 6) ? .06f : .46f) * (target - s.reduction);
        gain *= s.reduction;
        if (k == 8)
          gain = 1 + (g - 1) * minf(1, maxf(-1, (s.envelope - s.slow) /
                                                    (s.slow + .015f)));
      }
      for (int c = 0; c < 2; c++) {
        auto &v = s.ch[c];
        const float x = io[c][i];
        float y = x * gain;
        if (k == 3)
          y = soft(y * 1.22f) / 1.22f;
        if (k == 6)
          y = soft(y * .86f + .08f) - soft(.08f), y *= 1.17f;
        if (k == 7 || k == 9 || k == 10) {
          const double band = double(p[8]) * x + v.z1;
          v.z1 = double(p[9]) * x - p[11] * band + v.z2;
          v.z2 = double(p[10]) * x - p[12] * band;
          y = x + (band - x) *
                      (k == 10 ? 1 : minf(1, maxf(0, 1 - s.reduction) * 2));
        }
        if (k == 11)
          y = x + (c ? 1 : -1) * s.mean;
        if (k == 12)
          y = x + (c ? -1 : 1) * side * (g - 1);
        if (k >= 14) {
          float signal = x;
          if (k==19) {
            signal = x + (c ? 2 : -2)*side*p[15];
            signal *= c ? 1.009f : .991f;
          }
          if (k == 18) {
            v.pre += (x - v.pre) * p[14];
            signal -= .6f * v.pre;
          }
          float sum = 0;
          const int rate = eco ? 1 : 4;
          for (int h = 1; h <= rate; h++) {
            float q = (v.prev + (signal - v.prev) * h / rate) * g;
            if(k==19) {
              float bias = c ? .018f : .027f;
              q = soft(q+bias) - soft(bias);
              v.lp += .23f*(q-v.lp);
              q = .88f*q+.12f*v.lp;
            } else if (k == 15) {
              v.lp += .15f * (q - v.lp);
              q = soft(q - .18f * v.lp) + .13f * soft(v.lp);
            } else if (k == 16)
              q = minf(.83f, maxf(-.76f, q));
            else if (k == 17 || k == 18) {
              float tube = soft(q * 1.6f + .12f) - soft(.12f);
              q = soft(tube * 1.34f - .1f * v.lp);
              if (k == 18) {
                v.lp += p[13] * (q - v.lp);
                q = v.lp;
              }
            } else
              q = soft(q);
            sum += q;
          }
          v.prev = signal;
          y = sum / (rate * __builtin_sqrtf(g));
          if (k >= 16 && k <= 19) {
            v.dc += .0018f * (y - v.dc);
            y -= v.dc;
          }
        }
        io[c][i] = x + mix * (y - x);
      }
    }
  }
}
}
