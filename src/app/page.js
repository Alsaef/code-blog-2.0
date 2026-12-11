import Loading from '@/components/Loading';
import Message from '@/components/Message';
import ShowBlog from '@/components/ShowBlog';
import React, { Suspense } from 'react';

const API_BASE_URL =
  process.env.NEXT_PUBLIC_URI_API || 'https://codeblog-server.vercel.app';

const page = async () => {
  let blogs = [];

  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/blog`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      blogs = Array.isArray(data) ? data : [];
    } else {
      console.warn(`Failed to fetch blogs: HTTP ${res.status}`);
    }
  } catch (error) {
    console.warn('Could not reach blog API:', error?.message || error);
  }

  return (
    <div className='mt-20'>
      <Suspense fallback={<Loading></Loading>}>
        <ShowBlog blogs={blogs}></ShowBlog>
      </Suspense>
      <Message></Message>
    </div>
  );
};

export default page;
