import { getSortedPostsList, isPublishedPost } from "@/utils/content-utils";
import { formatDateToYYYYMMDD } from "@/utils/date-utils";

export async function GET(): Promise<Response> {
	const posts = await getSortedPostsList();

	const allPostsData = posts
		.filter(isPublishedPost)
		.map((post) => ({
			id: post.id,
			title: post.data.title,
			description: post.data.description,
			published: post.data.published.getTime(),
			publishedDate: formatDateToYYYYMMDD(post.data.published),
			category: post.data.category || "",
			password: Boolean(post.data.encrypted),
		}))
		// 日历按纯日期排序，忽略置顶
		.sort((a, b) => b.published - a.published);

	return new Response(JSON.stringify(allPostsData));
}
