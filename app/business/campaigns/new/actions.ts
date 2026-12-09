"use server";

import { track } from "@vercel/analytics/server";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth/guards";
import { getKoreaTodayString } from "@/lib/campaign-lifecycle";
import { logEvent } from "@/lib/events";
import { CAMPAIGN_IMAGE_BUCKET, readSubmittedCampaignImagePaths } from "@/lib/campaign-images";

const MAX_CAMPAIGN_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_CAMPAIGN_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

// 키워드는 한 줄에 쉼표로 나열하므로 쉼표로도 나눈다.
function splitKeywords(value: FormDataEntryValue | null) {
  return String(value ?? "")
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
}

// 요청사항은 문장이라 쉼표가 흔하다. 줄바꿈으로만 나눈다. 쉼표로 나누면
// "디저트, 커피 또는 굿즈 사진" 같은 문장이 두 조각으로 쪼개진다.
function splitRequirementLines(value: FormDataEntryValue | null) {
  return String(value ?? "")
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function getContentRequirements(formData: FormData) {
  const requirements = [
    ...formData.getAll("mission_options").map((value) => String(value).trim()).filter(Boolean),
    ...splitRequirementLines(formData.get("content_requirements"))
  ];
  const keywords = splitKeywords(formData.get("keywords"));

  return {
    keywords: Array.from(new Set(keywords)),
    requirements: Array.from(new Set(requirements))
  };
}

function toNullableNumber(value: FormDataEntryValue | null) {
  const raw = String(value ?? "").replace(/[^0-9]/g, "");
  return raw ? Number(raw) : null;
}

function toCoordinate(value: FormDataEntryValue | null) {
  const coordinate = Number(String(value ?? "").trim());
  return Number.isFinite(coordinate) ? coordinate : null;
}

function redirectWithError(message: string): never {
  logEvent("campaign.create_failed", { error: message });
  redirect(`/business/campaigns/new?error=${encodeURIComponent(message)}`);
}

function getImageFile(formData: FormData, fieldName: string) {
  const value = formData.get(fieldName);
  return value instanceof File && value.size > 0 ? value : null;
}

function getImageFiles(formData: FormData, fieldName: string) {
  return formData
    .getAll(fieldName)
    .filter((value): value is File => value instanceof File && value.size > 0);
}

function validateImageFile(file: File, label: string) {
  if (!ALLOWED_CAMPAIGN_IMAGE_TYPES.has(file.type)) {
    return `${label}는 JPG, PNG, WEBP 형식만 업로드할 수 있습니다.`;
  }

  if (file.size > MAX_CAMPAIGN_IMAGE_BYTES) {
    return `${label}는 10MB 이하 파일만 업로드할 수 있습니다.`;
  }

  return null;
}

function imageExtension(file: File) {
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  return "jpg";
}

async function uploadCampaignImage({
  supabase,
  userId,
  file
}: {
  supabase: Awaited<ReturnType<typeof requireRole>>["supabase"];
  userId: string;
  file: File;
}) {
  const path = `${userId}/campaigns/${Date.now()}-${randomUUID()}.${imageExtension(file)}`;
  const { error } = await supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).upload(path, file, {
    cacheControl: "31536000",
    contentType: file.type,
    upsert: false
  });

  if (error) throw new Error(error.message);

  const { data } = supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).getPublicUrl(path);

  return { path, publicUrl: data.publicUrl };
}

export async function createCampaign(formData: FormData) {
  const { supabase, user } = await requireRole("business", "/business/campaigns/new");
  const title = String(formData.get("title") ?? "").trim();
  const region = String(formData.get("region") ?? "").trim();
  const regionDetail = String(formData.get("region_detail") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const benefitValue = String(formData.get("benefit_value") ?? "").trim();
  const recruitCount = Number(formData.get("recruit_count") ?? 0);
  const recruitEnd = String(formData.get("recruit_end") ?? "");
  const selectionDate = String(formData.get("selection_date") ?? "");
  const submissionDue = String(formData.get("submission_due") ?? "");
  const latitude = toCoordinate(formData.get("latitude"));
  const longitude = toCoordinate(formData.get("longitude"));
  const coverImage = getImageFile(formData, "cover_image");
  const referenceImages = getImageFiles(formData, "reference_images").slice(0, 6);
  const submittedImages = readSubmittedCampaignImagePaths(formData, user.id);
  // 이 함수에서 실패로 끝나면 브라우저가 미리 올린 이미지를 지운다.
  const failWith = async (message: string): Promise<never> => {
    if (submittedImages.isValid && submittedImages.allPaths.length) {
      await supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).remove(submittedImages.allPaths);
    }
    redirectWithError(message);
  };
  const agreedToCampaign = formData.get("final_agree") === "on";
  const agreedToPointPolicy = formData.get("point_policy_agree") === "on";

  if (!title || !region || !description || !benefitValue || !recruitCount || !recruitEnd || !selectionDate) {
    return failWith("캠페인 제목, 주소, 선정 인원, 모집 마감일, 선정 발표일, 제공 내역, 상세 설명을 입력해주세요.");
  }

  if (!Number.isInteger(recruitCount) || recruitCount < 1 || recruitCount > 100) {
    return failWith("선정 인원은 1명 이상 100명 이하 정수로 입력해주세요.");
  }

  if (!agreedToCampaign || !agreedToPointPolicy) {
    return failWith("캠페인 내용과 포인트 이용 정책을 확인하고 동의해주세요.");
  }

  // 지오코딩이 못 찾는 주소도 있어 좌표는 없어도 저장한다. 좌표가 없으면 캠페인
  // 상세의 지도만 생략된다.
  if (!submittedImages.isValid) {
    return failWith("이미지 경로가 올바르지 않습니다. 사진을 다시 첨부해주세요.");
  }

  const usesUploadedPaths = Boolean(submittedImages.coverPath);
  if (!usesUploadedPaths && !coverImage) {
    return failWith("대표 이미지를 등록해주세요.");
  }

  if (recruitEnd < getKoreaTodayString()) {
    return failWith("모집 마감일은 오늘 또는 이후 날짜로 설정해주세요.");
  }

  if (selectionDate < recruitEnd) {
    return failWith("선정 발표일은 모집 마감일과 같거나 이후 날짜로 설정해주세요.");
  }

  if (submissionDue && selectionDate && submissionDue < selectionDate) {
    return failWith("콘텐츠 등록 마감일은 선정 발표일과 같거나 이후 날짜로 설정해주세요.");
  }

  const imageValidationError = (usesUploadedPaths ? [] : [coverImage as File, ...referenceImages])
    .map((file, index) => validateImageFile(file, index === 0 ? "대표 이미지" : "참고 사진"))
    .find(Boolean);

  if (imageValidationError) {
    return failWith(imageValidationError);
  }

  const { data: business, error: businessError } = await supabase
    .from("business_profiles")
    .select("id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (businessError || !business) {
    if (submittedImages.isValid && submittedImages.allPaths.length) {
      await supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).remove(submittedImages.allPaths);
    }
    redirect(`/business/dashboard?error=${encodeURIComponent("캠페인 생성 전 가게 프로필을 먼저 등록해주세요.")}`);
  }

  const uploadedPaths: string[] = [];
  let coverImageUrl = "";
  const referenceImageUrls: string[] = [];

  if (usesUploadedPaths) {
    // 브라우저가 이미 올린 이미지. 실패 시 아래 정리 로직이 같이 지우도록 넣어둔다.
    uploadedPaths.push(...submittedImages.allPaths);
    coverImageUrl = supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).getPublicUrl(submittedImages.coverPath).data.publicUrl;
    referenceImageUrls.push(
      ...submittedImages.referencePaths.map((path) => supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).getPublicUrl(path).data.publicUrl)
    );
  } else {
    try {
      // 구버전 화면에서 파일을 직접 보낸 경우(배포 직후 열려 있던 탭).
      const uploadedCoverImage = await uploadCampaignImage({ supabase, userId: user.id, file: coverImage as File });
      uploadedPaths.push(uploadedCoverImage.path);
      coverImageUrl = uploadedCoverImage.publicUrl;

      for (const image of referenceImages) {
        const uploadedImage = await uploadCampaignImage({ supabase, userId: user.id, file: image });
        uploadedPaths.push(uploadedImage.path);
        referenceImageUrls.push(uploadedImage.publicUrl);
      }
    } catch (uploadError) {
      if (uploadedPaths.length) await supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).remove(uploadedPaths);
      const message = uploadError instanceof Error ? uploadError.message : "이미지 업로드 중 오류가 발생했습니다.";
      return failWith(message);
    }
  }

  const { data: createdCampaign, error } = await supabase.from("campaigns").insert({
    business_id: business.id,
    title,
    description,
    campaign_type: String(formData.get("campaign_type") ?? "visit"),
    region,
    region_detail: regionDetail || null,
    latitude,
    longitude,
    category: String(formData.get("category") ?? ""),
    recruit_count: recruitCount,
    recruit_start: String(formData.get("recruit_start") ?? "") || null,
    recruit_end: recruitEnd,
    selection_date: selectionDate,
    visit_start: String(formData.get("visit_start") ?? "") || null,
    visit_end: String(formData.get("visit_end") ?? "") || null,
    submission_due: submissionDue || null,
    benefit_type: String(formData.get("benefit_type") ?? ""),
    benefit_value: benefitValue,
    fee: toNullableNumber(formData.get("fee")),
    content_requirements: getContentRequirements(formData),
    usage_rights: String(formData.get("usage_rights") ?? ""),
    status: "draft",
    billing_mode: "points_v1",
    cover_image_url: coverImageUrl,
    reference_image_urls: referenceImageUrls,
    beginner_friendly: formData.get("beginner_friendly") === "on"
  }).select("id").single();

  if (error || !createdCampaign) {
    if (uploadedPaths.length) await supabase.storage.from(CAMPAIGN_IMAGE_BUCKET).remove(uploadedPaths);
    return failWith(error?.message ?? "캠페인 초안을 저장하지 못했습니다.");
  }

  const { data: submissionResult, error: submissionError } = await supabase.rpc("submit_campaign_for_review", {
    target_campaign_id: createdCampaign.id,
    target_idempotency_key: `campaign_reserve:${createdCampaign.id}`
  });

  if (submissionError) {
    logEvent("campaign.submit_failed", { error: submissionError.message, campaignId: createdCampaign.id });
    redirect(`/business/dashboard?campaign=${createdCampaign.id}&error=${encodeURIComponent(submissionError.message)}`);
  }

  const result = Array.isArray(submissionResult) ? submissionResult[0] : submissionResult;
  if (!result?.submitted) {
    const params = new URLSearchParams({
      campaign: createdCampaign.id,
      required: String(result?.required_points ?? recruitCount * 5000),
      shortfall: String(result?.shortfall_points ?? recruitCount * 5000)
    });
    redirect(`/business/points?${params.toString()}`);
  }

  await track("campaign_submitted", { recruitCount }).catch(() => {});
  logEvent("campaign.created", { campaignId: createdCampaign.id, recruitCount });

  redirect("/business/dashboard");
}
