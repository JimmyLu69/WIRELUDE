// Purpose-built single-instance test effect, only for the isolated bridge test.
// Build against the official VST3 C interface. No SDK source is bundled here.
#include "vst3_c_api.h"
#include <cstring>
#include <cstdio>
#include <cmath>
#include <cstdlib>
#include <atomic>

static Steinberg_IPluginFactoryVtbl factoryTable{};
static Steinberg_Vst_IComponentVtbl componentTable{};
static Steinberg_Vst_IEditControllerVtbl controllerTable{};
static Steinberg_Vst_IAudioProcessorVtbl processorTable{};
static Steinberg_IPluginFactory factory{&factoryTable};
static Steinberg_Vst_IComponent component{&componentTable};
static Steinberg_Vst_IEditController controller{&controllerTable};
static Steinberg_Vst_IAudioProcessor processor{&processorTable};
static const Steinberg_TUID probeId=SMTG_INLINE_UID(0x7a91b182,0xad6a4c2f,0x8dd033cb,0xf3e8d12b);
static std::atomic<double> gain{.5};

static int query(void* self, const char* id, void** result) {
  *result=nullptr;
  if (!std::memcmp(id,Steinberg_FUnknown_iid,16)) *result=self;
  else if (self==&factory) {
    if (!std::memcmp(id,Steinberg_IPluginFactory_iid,16)) *result=&factory;
  } else {
    if (!std::memcmp(id,Steinberg_Vst_IComponent_iid,16)) *result=&component;
    if (!std::memcmp(id,Steinberg_Vst_IAudioProcessor_iid,16)) *result=&processor;
    if (!std::memcmp(id,Steinberg_Vst_IEditController_iid,16)) *result=&controller;
  }
  return *result ? Steinberg_kResultOk : Steinberg_kNoInterface;
}
template<class T> static void init(T& t) {
  t.queryInterface=query;
  t.addRef=[](void*){return 2u;};
  t.release=[](void*){return 1u;};
}
static int process(void*,Steinberg_Vst_ProcessData* d) {
  if (!d->numInputs||!d->numOutputs||d->symbolicSampleSize) return 0;
  if (auto changes=d->inputParameterChanges) {
    for (int i=0;i<changes->lpVtbl->getParameterCount(changes);i++) {
      auto entry=changes->lpVtbl->getParameterData(changes,i);
      if(!entry||entry->lpVtbl->getParameterId(entry)!=17)continue;
      int n=entry->lpVtbl->getPointCount(entry),at;
      double g;
      if (n>0&&!entry->lpVtbl->getPoint(entry,n-1,&at,&g)) gain.store(g);
    }
  }
  float scale=(float)gain.load();
  for (int ch=0; ch<d->inputs[0].numChannels && ch<d->outputs[0].numChannels;ch++) {
    auto src=d->inputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32[ch];
    auto dst=d->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32[ch];
    if(src&&dst) for(int i=0;i<d->numSamples;i++) dst[i]=scale*src[i];
  }
  d->outputs[0].silenceFlags=0;
  return 0;
}
#define API extern "C" __declspec(dllexport)
API bool InitDll(){return true;}
API bool ExitDll(){return true;}
API Steinberg_IPluginFactory* GetPluginFactory() {
  auto& f=factoryTable; auto& c=componentTable;
  auto& a=processorTable; auto& e=controllerTable;
  init(f);init(c);init(e);init(a);
  f.countClasses=[](void*){return 1;};
  f.getFactoryInfo=[](void*,Steinberg_PFactoryInfo* info){
    *info={};std::strcpy(info->vendor,"WIRELUDE");return 0;
  };
  f.getClassInfo=[](void*,int index,Steinberg_PClassInfo* info){
    if(index)return 1;
    *info={};std::memcpy(info->cid,probeId,16);
    std::strcpy(info->category,"Audio Module Class");
    std::strcpy(info->name,"Wirelude Probe");
    info->cardinality=1;
    return 0;
  };
  f.createInstance=[](void*,const char* cid,const char* iid,void** o){
    return std::memcmp(cid,probeId,16)?1:query(&component,iid,o);
  };
  e.initialize=c.initialize=[](void*,Steinberg_FUnknown*){return 0;};
  e.terminate=c.terminate=[](void*){return 0;};
  c.getControllerClassId=[](void*,char*){return 1;};
  c.setIoMode=[](void*,int){return 0;};
  c.getBusCount=[](void*,int type,int){return type?0:1;};
  c.getBusInfo=[](void*,int type,int dir,int index,Steinberg_Vst_BusInfo* bus){
    if(type||index)return 1;
    *bus={};bus->direction=dir;bus->channelCount=2;bus->flags=1;
    std::memcpy(bus->name,u"Stereo",14);return 0;
  };
  c.getRoutingInfo=[](void*,Steinberg_Vst_RoutingInfo*,Steinberg_Vst_RoutingInfo*){return 1;};
  c.activateBus=[](void*,int,int,int,Steinberg_TBool){return 0;};
  a.setProcessing=c.setActive=[](void*,Steinberg_TBool){return 0;};
  e.setComponentState=e.setState=e.getState=c.setState=c.getState=[](void*,Steinberg_IBStream*){return 1;};
  a.setBusArrangements=[](void*,Steinberg_uint64* in,int n,Steinberg_uint64* out,int m){
    return n==1&&m==1&&*in==3&&*out==3?0:1;
  };
  a.getBusArrangement=[](void*,int,int,Steinberg_uint64* arr){*arr=3;return 0;};
  a.canProcessSampleSize=[](void*,int size){return size?1:0;};
  a.getLatencySamples=a.getTailSamples=[](void*){return 0u;};
  a.setupProcessing=[](void*,Steinberg_Vst_ProcessSetup*){return 0;};
  a.process=process;
  e.getParameterCount=[](void*){return 1;};
  e.getParameterInfo=[](void*,int i,Steinberg_Vst_ParameterInfo* info){
    if(i)return 1;
    *info={};info->id=17;info->defaultNormalizedValue=.5;info->flags=1;
    std::memcpy(info->title,u"Probe",12);return 0;
  };
  e.getParamStringByValue=[](void*,unsigned,double v,char16_t* text){
    char tmp[64]={};
    std::snprintf(tmp,sizeof tmp,"%.6f",v);
    for(int i=0;i<64;i++)text[i]=tmp[i];return 0;
  };
  e.getParamValueByString=[](void*,unsigned,char16_t* text,double* v){
    char tmp[64]={};for(int i=0;i<63&&text[i];i++)tmp[i]=char(text[i]);*v=std::atof(tmp);return 0;
  };
  e.normalizedParamToPlain=e.plainParamToNormalized=[](void*,unsigned,double v){return v;};
  e.getParamNormalized=[](void*,unsigned){return gain.load();};
  e.setParamNormalized=[](void*,unsigned,double v){gain.store(v);return 0;};
  e.setComponentHandler=[](void*,Steinberg_Vst_IComponentHandler*){return 0;};
  e.createView=[](void*,const char*)->Steinberg_IPlugView*{return nullptr;};
  return &factory;
}
