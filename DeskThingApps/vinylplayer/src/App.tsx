import React from "react";
import { DISPLAY_ITEMS } from "@shared/recordTypes";
import { ClockComponent } from "./components/ClockComponent";
import {
  recordXAlignMap,
  recordYAlignMap,
  sizeClassMap,
} from "./constants/settingMaps";
import { useSettingStore } from "./stores/settingsStore";
import { useMusicStore } from "./stores/musicStore";

const INVISIBLE_MEDIA_CHARACTERS = /[\u200B-\u200D\u2060\uFEFF]/g;
const EMPTY_MEDIA_TEXT =
  /^(?:nothing|none|unknown|nomedia|notrack|nosong|notitle|noartist|noalbum)+$/;

const getDisplayableMediaText = (value?: string): string => {
  const text =
    value
      ?.normalize("NFKC")
      .replace(INVISIBLE_MEDIA_CHARACTERS, "")
      .replace(/\s+/g, " ")
      .trim() || "";
  const placeholderKey = text.toLowerCase().replace(/[^a-z]/g, "");
  return EMPTY_MEDIA_TEXT.test(placeholderKey) ? "" : text;
};

const App: React.FC = () => {
  const settings = useSettingStore((state) => state.settings);
  const isPlaying = useMusicStore((state) => state.isPlaying);
  const songData = useMusicStore((state) => state.songData);
  const textColor = useMusicStore((state) => state.textColor);
  const bgColor = useMusicStore((state) => state.bgColor);

  return (
    settings && (
      <div
        className="flex-col w-screen h-screen flex justify-center items-center p-8"
        style={{
          background: bgColor,
        }}
      >
        {settings?.display?.value?.includes(DISPLAY_ITEMS.BG_THUMBNAIL) && (
          <div
            className="absolute w-screen h-screen"
            style={{
              backgroundImage: `url(${songData?.thumbnail})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
              filter: `blur(${settings?.bgBlur?.value || 10}px) ${
                settings?.display.value.includes(DISPLAY_ITEMS.BG_DARKENED)
                  ? "brightness(0.5)"
                  : ""
              }`,
            }}
          />
        )}
        <div
          className={`
            fixed 
					${
            recordXAlignMap[settings?.recordSize?.value || "small"][
              settings?.recordPosX?.value || "left"
            ]
          } 
					${
            recordYAlignMap[settings?.recordSize?.value || "small"][
              settings?.recordPosY?.value || "top"
            ]
          } 
					left-[-100vh] 
					rounded-full 
					${sizeClassMap[settings?.recordSize?.value]}
          `}
          style={{
            transform: `translate(${settings?.recordXOffset?.value || 0}%, ${
              settings?.recordYOffset?.value || 0
            }%)`,
          }}
        >
          <div className={`relative w-full h-full ${isPlaying ? "animate-spin-slow" : ""}`}>
            <div
              style={{ backgroundImage: `url(./vinyl.svg)` }}
              className="absolute border-black w-full h-full bg-cover bg-center bg-no-repeat "
            />
            <div
              style={{
                backgroundImage: `url(${
                  settings?.display?.value?.includes(
                    DISPLAY_ITEMS.RECORD_THUMBNAIL
                  )
                    ? songData?.thumbnail
                    : ""
                })`,
                filter: settings?.display?.value?.includes(
                  DISPLAY_ITEMS.BG_DARKENED
                )
                  ? "brightness(0.5)"
                  : "",
              }}
              className="absolute rounded-full border-black border-2 w-[65%] h-[65%] top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-cover bg-center bg-no-repeat"
            />
          </div>
        </div>
        {settings?.display?.value?.includes(DISPLAY_ITEMS.CLOCK) && (
          <div className="absolute top-2 w-full flex justify-center">
            <ClockComponent />
          </div>
        )}
        <div
          data-media-text
          className="w-full h-full flex flex-col justify-center items-center text-center relative"
        >
          {settings?.display?.value?.includes(DISPLAY_ITEMS.ALBUM) && (
            <p
              className="w-full text-xl text-center font-light"
              style={{ color: textColor }}
            >
              {getDisplayableMediaText(songData?.album)}
            </p>
          )}
          {settings?.display?.value?.includes(DISPLAY_ITEMS.TITLE) && (
            <p
              className="w-full text-4xl text-center font-bold"
              style={{ color: textColor }}
            >
              {getDisplayableMediaText(songData?.track_name)}
            </p>
          )}
          {settings?.display?.value?.includes(DISPLAY_ITEMS.ARTISTS) && (
            <p
              className="w-full text-3xl text-center font-normal"
              style={{ color: textColor }}
            >
              {getDisplayableMediaText(songData?.artist)}
            </p>
          )}
        </div>
      </div>
    )
  );
};

export default App;
