// Freestanding stereo insert. All storage belongs to one WASM instance.
// The first four planes contain L/R input/output and optional L/R detector.
static float io[4][128];
static float param[24][16];
struct Channel {
  float z1, z2, prev, lp, dc, pre, det1, det2;
};
struct State {
  Channel ch[2];
  float envelope, slow, reduction, memory, last, mean;
};
static State state[24];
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
__attribute__((export_name("samples"))) float *samples() { return io[0]; }
__attribute__((export_name("params"))) float *params() { return param[0]; }
__attribute__((export_name("process"))) void process(int frames, int count,
                                                     int eco, int start) {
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
    for (int i = 0; i < frames; i++) {
      const int key = p[7] ? 2 : 0;
      float peak = maxf(absf(io[key][i]), absf(io[key + 1][i]));
      float side = (io[0][i] - io[1][i]) * .5f;
      if (k == 11)
        s.mean += p[13] * (side - s.mean);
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
          float band = p[8] * x + v.z1;
          v.z1 = p[9] * x - p[11] * band + v.z2;
          v.z2 = p[10] * x - p[12] * band;
          y = x + (band - x) *
                      (k == 10 ? 1 : minf(1, maxf(0, 1 - s.reduction) * 2));
        }
        if (k == 11)
          y = x + (c ? 1 : -1) * s.mean;
        if (k == 12)
          y = x + (c ? -1 : 1) * side * (g - 1);
        if (k >= 14) {
          float signal = x;
          if (k == 18) {
            v.pre += (x - v.pre) * p[14];
            signal -= .6f * v.pre;
          }
          float sum = 0;
          const int rate = eco ? 1 : 4;
          for (int h = 1; h <= rate; h++) {
            float q = (v.prev + (signal - v.prev) * h / rate) * g;
            if (k == 15) {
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
          if (k == 16 || k == 17 || k == 18) {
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
