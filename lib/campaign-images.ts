import { createClient } from "@/lib/supabase";

// 캠페인 이미지는 브라우저가 스토리지에 직접 올리고, 서버 액션에는 경로만 보낸다.
// Vercel 함수 요청 본문은 4.5MB로 제한돼서 폰 사진 몇 장만 실어도 413으로 거절되고,
// 서버 코드가 실행되지 않아 로그도 남지 않는다. 버킷 정책(용량 10MB, JPG/PNG/WEBP,
// 본인 폴더 + 가게 회원)이 업로드를 검사한다.
export const CAMPAIGN_IMAGE_BUCKET = "campaign-images";

export function isOwnedCampaignImagePath(userId: string, path: string) {
  const prefix = `${userId}/campaigns/`;
  if (!path.startsWith(prefix)) return false;

  const fileName = path.slice(prefix.length);
  return /^[a-zA-Z0-9._-]+\.(?:jpe?g|png|webp)$/i.test(fileName);
}

function imageExtension(file: File) {
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  return "jpg";
}

// 하나라도 실패하면 이미 올린 것을 지우고 예외를 던진다.
export async function uploadCampaignImages(files: File[]) {
  if (!files.length) return [];

  const supabase = createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) throw new Error("로그인 정보를 확인할 수 없습니다.");

  const uploadedPaths: string[] = [];
  try {
    for (const file of files) {
      const uniquePart = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const path = `${user.id}/campaigns/${Date.now()}-${uniquePart}.${imageExtension(file)}`;
      const { error } = await supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).upload(path, file, {
        cacheControl: "31536000",
        contentType: file.type,
        upsert: false
      });
      if (error) throw new Error(error.message);
      uploadedPaths.push(path);
    }
  } catch (uploadError) {
    await removeCampaignImages(uploadedPaths);
    throw uploadError;
  }

  return uploadedPaths;
}

export async function removeCampaignImages(paths: string[]) {
  if (!paths.length) return;
  try {
    await createClient().storage.from(CAMPAIGN_IMAGE_BUCKET).remove(paths);
  } catch {
    // 정리 실패는 사용자 안내를 막지 않는다. 고아 파일만 남는다.
  }
}

export const CAMPAIGN_IMAGE_UPLOAD_FAILED_MESSAGE =
  "사진 업로드에 실패했습니다. 네트워크 상태를 확인한 뒤 다시 시도해주세요. 입력한 내용은 그대로 남아 있습니다.";

// 서버 액션에서 브라우저가 보낸 경로를 읽는다. 남의 폴더 경로는 거절한다.
export function readSubmittedCampaignImagePaths(formData: FormData, userId: string) {
  const coverPath = String(formData.get("cover_image_path") ?? "").trim();
  const referencePaths = formData
    .getAll("reference_image_paths")
    .map((value) => String(value).trim())
    .filter(Boolean)
    .slice(0, 6);
  const allPaths = [coverPath, ...referencePaths].filter(Boolean);

  return {
    coverPath,
    referencePaths,
    allPaths,
    isValid: allPaths.every((path) => isOwnedCampaignImagePath(userId, path))
  };
}
